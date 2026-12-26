// 数据库每日备份到 GitHub 私有仓库（收费产品的数据兜底）
// 原理：GitHub Contents API PUT（base64），双写 dated 文件 + latest.db 滚动覆盖
// 需要环境变量（缺任一则静默跳过，不影响主链路）：
//   GITHUB_BACKUP_REPO   如 "SheldonZhuang/stocksentinel-backup"（必须是私有仓库）
//   GITHUB_BACKUP_TOKEN  fine-grained PAT，仅授予该仓库的 Contents: Read and write
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import axios from 'axios';
import { DB_PATH, getLatestSnapshot } from './storage.js';
import { todayET } from './datetime.js';

const API = 'https://api.github.com';

// 备份加密（116号，2026-07-30 用户拍板）：GitHub 私仓里的整库含用户邮箱/密码哈希/API key，
// PAT 泄漏即全量泄漏。配置 BACKUP_ENCRYPTION_KEY（64位hex=32字节）后上传前 AES-256-GCM 加密；
// 未配置则保持明文（向后兼容）。格式：magic "SSENCv1" + iv(12B) + authTag(16B) + 密文。
// ⚠️ 密钥丢失=全部加密备份作废——本机与 Railway 必须配同一把钥匙，并在密码管理器留底。
const ENC_MAGIC = Buffer.from('SSENCv1');

function encryptionKey() {
  const hex = process.env.BACKUP_ENCRYPTION_KEY;
  if (!hex) return null;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    console.warn('[backup] BACKUP_ENCRYPTION_KEY must be 64 hex chars (32 bytes) — encryption disabled');
    return null;
  }
  return Buffer.from(hex, 'hex');
}

export function encryptBackup(buf) {
  const key = encryptionKey();
  if (!key) return buf;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([ENC_MAGIC, iv, cipher.getAuthTag(), enc]);
}

export function decryptBackupIfNeeded(buf) {
  if (!buf.slice(0, ENC_MAGIC.length).equals(ENC_MAGIC)) return buf; // 明文旧备份
  const key = encryptionKey();
  if (!key) throw new Error('backup is encrypted but BACKUP_ENCRYPTION_KEY not set');
  const iv = buf.slice(ENC_MAGIC.length, ENC_MAGIC.length + 12);
  const tag = buf.slice(ENC_MAGIC.length + 12, ENC_MAGIC.length + 28);
  const data = buf.slice(ENC_MAGIC.length + 28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

function headers() {
  return {
    Authorization: `Bearer ${process.env.GITHUB_BACKUP_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

async function putFile(repo, path, contentB64, message) {
  const url = `${API}/repos/${repo}/contents/${path}`;
  // 已存在的文件需要带当前 sha 才能覆盖
  let sha;
  try {
    const cur = await axios.get(url, { headers: headers(), timeout: 20000 });
    sha = cur.data?.sha;
  } catch (err) {
    if (err.response?.status !== 404) throw err; // 404=新文件，其余错误上抛
  }
  await axios.put(url, { message, content: contentB64, ...(sha ? { sha } : {}) }, {
    headers: headers(),
    timeout: 60000,
    maxBodyLength: Infinity,
  });
}

async function getFileJson(repo, path) {
  try {
    const url = `${API}/repos/${repo}/contents/${path}`;
    const res = await axios.get(url, { headers: headers(), timeout: 20000 });
    return JSON.parse(Buffer.from(res.data.content.replace(/\n/g, ''), 'base64').toString('utf8'));
  } catch {
    return null; // 404/解析失败 → 无守卫信息，按无远端处理
  }
}

// 用户侧写入（注册/自选股/override/API key）的防抖即时备份：
// GitHub 备份原本只在每日 cron 末尾跑一次，Railway 文件系统非持久化时，
// "上次备份之后~下次重部署之前"的用户写入会永久丢失（最长24小时窗口）。
// 防抖60秒把窗口收窄到分钟级；备份自身失败静默（下一次写入或明日 cron 会再试）。
let userBackupTimer = null;
export function scheduleUserDataBackup(delayMs = 60000) {
  if (userBackupTimer) return;
  userBackupTimer = setTimeout(() => {
    userBackupTimer = null;
    backupDatabase().then(r => { if (r?.ok === false) console.warn('[backup] user-data backup failed:', r.error); }).catch(() => {});
  }, delayMs);
  userBackupTimer.unref?.(); // 不阻止进程退出
}

/**
 * 启动时恢复：DB 文件不存在且备份配置齐全时，从 GitHub 拉回 latest.db。
 * 动机：Railway 容器文件系统非持久化，重部署即丢库——track record（收费产品核心资产）
 * 依赖每日备份兜底，但此前只有上传没有恢复路径，重部署后是从空库重新积累。
 * 必须在任何 getDb() 调用之前执行（storage 是懒加载，server 启动链首个查询前调用即可）。
 * 本地已有 DB 文件时不动（本地开发不被云端备份覆盖）。
 * @returns {{restored|skipped: boolean, reason?: string}}
 */
export async function restoreDatabaseIfMissing() {
  const repo = process.env.GITHUB_BACKUP_REPO;
  if (!repo || !process.env.GITHUB_BACKUP_TOKEN) {
    return { skipped: true, reason: 'backup env not set' };
  }
  // 双实例守卫对称补齐（120号）：备份仓 latest.db 专属 primary（云端）——replica（本机）
  // 丢库时若从它恢复，等于把云端的用户表/API key/快照整库落到本机，本机身份静默被云端
  // 替换且后续 cron 在"云端分叉"上继续写。replica 丢库应从本机自身渠道恢复，不碰云端备份
  if ((process.env.INSTANCE_ROLE || 'primary') === 'replica') {
    return { skipped: true, reason: 'replica instance does not restore from primary backups' };
  }
  if (fs.existsSync(DB_PATH)) return { skipped: true, reason: 'db file exists' };
  try {
    const url = `${API}/repos/${repo}/contents/backups/latest.db`;
    // GitHub Contents API 对 >1 MB 文件在 JSON 里不返回 content（encoding:"none"）——
    // 2026-12-24 前这里直接当"无备份"以空库启动，2026-12 的库已 2.4 MB。
    // 有 content 用 base64；没有则用 raw 媒体类型取二进制（大小不限）
    const meta = await axios.get(url, { headers: headers(), timeout: 60000 });
    let buf;
    if (meta.data?.content) {
      buf = Buffer.from(String(meta.data.content).replace(/\n/g, ''), 'base64');
    } else {
      const raw = await axios.get(url, { headers: { ...headers(), Accept: 'application/vnd.github.raw+json' }, responseType: 'arraybuffer', timeout: 120000 });
      buf = Buffer.from(raw.data);
    }
    if (!buf?.length) return { skipped: true, reason: 'no latest.db in backup repo' };
    // 加密备份先解密（明文旧备份原样通过）；密钥缺失/错误 → fail-open 空库启动
    try {
      buf = decryptBackupIfNeeded(buf);
    } catch (err) {
      console.warn('[backup] decrypt failed (starting with empty db):', err.message);
      return { skipped: true, reason: `decrypt failed: ${err.message}` };
    }
    // 完整性护栏（2026-07-30，L4）：坏文件落盘会让 sql.js 初始化永久 rejected → 全接口 500。
    // 校验 SQLite 文件头魔数与最小体积，不合格视同无备份（fail-open 空库启动，好过全站瘫痪）
    if (buf.length < 4096 || !buf.slice(0, 16).toString('latin1').startsWith('SQLite format 3')) {
      console.warn('[backup] latest.db failed integrity check (bad header/size), starting with empty db');
      return { skipped: true, reason: 'backup file failed integrity check' };
    }
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    // 与 storage.persist 同款原子写：写临时文件再改名
    const tmpPath = `${DB_PATH}.restore.tmp`;
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, DB_PATH);
    console.log(`[backup] database restored from ${repo} (${(buf.length / 1024).toFixed(0)} KB)`);
    return { restored: true, sizeKb: Math.round(buf.length / 1024) };
  } catch (err) {
    const status = err.response?.status;
    if (status === 404) return { skipped: true, reason: 'no backup found (fresh deployment)' };
    console.warn('[backup] restore failed (starting with empty db):', err.message);
    return { skipped: true, reason: err.message };
  }
}

/**
 * 执行一次备份；返回 {ok|skipped, ...}，任何失败返回 {ok:false, error}（不抛）
 * 新旧容器竞态守卫：滚动部署重叠期两个容器都会跑备份，若旧容器较后完成会用旧库
 * 覆盖新库的 latest.db——上传前比较远端 meta 的快照日期，本地更旧则跳过 latest.db。
 */
export async function backupDatabase() {
  const repo = process.env.GITHUB_BACKUP_REPO;
  if (!repo || !process.env.GITHUB_BACKUP_TOKEN) {
    return { skipped: true, reason: 'GITHUB_BACKUP_REPO / GITHUB_BACKUP_TOKEN not set' };
  }
  // 双实例守卫（2026-07-30 审查修复，H2）：本机与云端是各自独立的 DB（用户表/API key 不同），
  // 却写同一 latest.db 与同名 dated 路径——快照日期守卫两边每天相同必然放行，内容在两个
  // 分叉库之间"谁后完成谁覆盖"；云端卷丢失时可能把本机库整个恢复上去（云端用户静默蒸发）。
  // replica 实例（本机）不上传备份，仓库专属 primary（云端）
  if ((process.env.INSTANCE_ROLE || 'primary') === 'replica') {
    return { skipped: true, reason: 'replica instance does not upload backups' };
  }
  try {
    if (!fs.existsSync(DB_PATH)) return { ok: false, error: `db file not found: ${DB_PATH}` };
    const buf = encryptBackup(fs.readFileSync(DB_PATH));
    const b64 = buf.toString('base64');
    // 132号：备份在美东 21:00 跑，UTC 已是次日 → 文件名按美东日期，与快照日期口径一致
    const day = todayET();
    const dated = `backups/${day.slice(0, 4)}/stock-sentinel-${day}.db`;
    const localSnapDate = (await getLatestSnapshot().catch(() => null))?.date || null;

    await putFile(repo, dated, b64, `backup ${day}`);

    const remoteMeta = await getFileJson(repo, 'backups/latest.meta.json');
    if (remoteMeta?.snapshotDate && localSnapDate && remoteMeta.snapshotDate > localSnapDate) {
      console.warn(`[backup] skip latest.db: remote snapshot ${remoteMeta.snapshotDate} newer than local ${localSnapDate}`);
      return { ok: true, sizeKb: Math.round(buf.length / 1024), paths: [dated], latestSkipped: true };
    }
    await putFile(repo, 'backups/latest.db', b64, `latest ${day}`);
    await putFile(repo, 'backups/latest.meta.json',
      Buffer.from(JSON.stringify({ snapshotDate: localSnapDate, backedUpAt: new Date().toISOString() })).toString('base64'),
      `meta ${day}`);
    console.log(`[backup] database backed up to ${repo} (${(buf.length / 1024).toFixed(0)} KB)`);
    return { ok: true, sizeKb: Math.round(buf.length / 1024), paths: [dated, 'backups/latest.db'] };
  } catch (err) {
    const msg = err.response ? `HTTP ${err.response.status}: ${JSON.stringify(err.response.data).slice(0, 150)}` : err.message;
    console.warn('[backup] failed:', msg);
    return { ok: false, error: msg };
  }
}
