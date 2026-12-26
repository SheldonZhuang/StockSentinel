import { Resend } from 'resend';
import crypto from 'crypto';

// 一键退订（116号，Gmail/Yahoo 2024 起对群发者强制 List-Unsubscribe）：
// token = HMAC(email, JWT_SECRET)，退订端点在 server.js /api/unsubscribe（GET 确认 + POST 一键）
export function unsubscribeToken(email) {
  return crypto.createHmac('sha256', process.env.JWT_SECRET || 'no-secret')
    .update(email.trim().toLowerCase()).digest('hex').slice(0, 32);
}
function unsubscribeUrl(email) {
  const base = process.env.BACKEND_PUBLIC_URL || 'https://api.stocksentinel.sheldontek.com';
  return `${base}/api/unsubscribe?e=${encodeURIComponent(email)}&t=${unsubscribeToken(email)}`;
}

// 双实例架构（2026-07-30，H2）：本机 Windows 计划任务与 Railway 云端各自独立跑每日 cron，
// 两边都配了 Resend 时订阅用户会在信号变更日收到两封（内容还可能因两库快照差异互相矛盾）。
// replica 实例只压制"订阅者群发"；S5 执行指令与运维告警仅发管理员，双发是可接受的冗余
const isReplica = () => (process.env.INSTANCE_ROLE || 'primary') === 'replica';

// Resend SDK（2026-07-30 审查修复，H1）：其 fetchRequest 对 API 错误与网络异常一律
// catch 后返回 {data:null, error}，**从不 reject**——不检查 error 字段的话，域名未验证/
// 限流/额度超限等全部失败都会被计为"发送成功"，重试与升级告警链路全部变成死代码。
// 另：Resend 默认限速 2 req/s，群发必须串行加间隔，并发 allSettled 会自撞 429
async function sendOne(resend, msg) {
  // 发件走后已验证域名（RESEND_FROM），回复统一转到公司邮箱（RESEND_REPLY_TO）；未设则用 Resend 默认
  const replyTo = process.env.RESEND_REPLY_TO;
  const { error } = await resend.emails.send(replyTo ? { ...msg, replyTo } : msg);
  if (error) throw new Error(error.message || error.name || 'resend send failed');
}

// HTML 实体转义（2026-07-30，M3）：note/quote 可能携带网页/新闻稿摘录（不可信输入），
// 直插邮件 HTML 会把注入的标签/钓鱼链接原样发给全部订阅者
export function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const SIGNAL_LABELS = {
  attack: '🟢 进攻 Attack',
  neutral: '🟡 观望 Watch',
  reduce: '🟠 减仓观望 Reduce',
  defense: '🔴 防守 Defense',
  loose: '宽松 Loose',
  tight: '收紧 Tight',
};

const DIM_LABELS = {
  monetary: '货币政策 Monetary',
  fiscal: '财政政策 Fiscal',
  admin: '行政政策 Administrative',
  aiSupply: 'AI供需 AI Supply/Demand',
};

const BUBBLE_REASON_LABELS = {
  modelUsage: '模型调用量下滑 Model usage declining',
  capex: '云厂商资本开支同比转负 Hyperscaler CapEx YoY negative',
};

/**
 * 生成示警邮件的主题与正文（导出供单测）
 * @param {object} payload - { finalSignal, changes, details }
 *   changes: detectSignalChanges() 的输出
 *   details: { monetary, fiscal, admin, aiSupply, fiscalOutlaysChangePct, epuTradePercentile,
 *              semiIpYoy, modelUsageTrendPct, capexYoY }
 */
export function buildAlertEmail(payload) {
  const { finalSignal, changes, details = {} } = payload;

  const lines = [];
  for (const c of changes) {
    if (c.kind === 'final') {
      lines.push(`⚡ 最终信号变更 Signal changed: <strong>${SIGNAL_LABELS[c.from]}</strong> → <strong>${SIGNAL_LABELS[c.to]}</strong>`);
    } else if (c.kind === 'dimTight') {
      lines.push(`🔴 ${DIM_LABELS[c.dim]} 转为收紧 turned TIGHT${dimDetail(c.dim, details)}`);
    } else if (c.kind === 'bubble') {
      const reasons = (c.reasons || []).map(r => BUBBLE_REASON_LABELS[r] || r).join('；');
      lines.push(`⚠️ AI泡沫预警触发 Bubble warning triggered：${reasons}`);
    } else if (c.kind === 'capexGuidance') {
      const noteStr = c.note ? `（${escapeHtml(c.note)}）` : '';
      lines.push(`🔴 云厂商CapEx指引下修事件录入 Hyperscaler CapEx guidance cut recorded${noteStr}——未来资本开支缩减与AI供过于求的前瞻信号，AI供需维即时转收紧 forward signal of CapEx contraction & AI oversupply; AI supply/demand dimension turns TIGHT immediately`);
    } else if (c.kind === 'sahmLockOn') {
      const sahmStr = details.sahmValue != null ? `（当前值 ${Number(details.sahmValue).toFixed(2)}）` : '';
      lines.push(`🔴 萨姆规则触发，进入衰退防守锁定 Sahm Rule triggered, recession defense lock activated${sahmStr}`);
    } else if (c.kind === 'sahmLockOff') {
      lines.push(`🟢 萨姆规则衰退防守锁定已解除 Sahm Rule recession defense lock released`);
    } else if (c.kind === 'reactiveAdjustmentLockOn') {
      const bpStr = c.bp != null ? `（单次调整 ${c.bp}bp）` : '';
      lines.push(`🔴 应对式利率调整触发，进入衰退防守锁定 Reactive rate adjustment triggered, recession defense lock activated${bpStr}`);
    } else if (c.kind === 'reactiveAdjustmentLockOff') {
      lines.push(`🟢 应对式利率调整防守锁定已解除 Reactive rate adjustment defense lock released`);
    }
  }

  const fmt = (v, suffix = '%') => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}${suffix}`);
  // 顺序遵循策略主线：长线看供需（AI供需），短线看政策（货币/财政/行政）
  const statusRows = [
    ['AI供需 AI Supply/Demand', details.aiSupply, details.semiIpYoy !== undefined ? `半导体产出 Semi Output ${fmt(details.semiIpYoy)}` : ''],
    ['货币政策 Monetary', details.monetary],
    ['财政政策 Fiscal', details.fiscal, details.fiscalOutlaysChangePct != null ? `联邦支出TTM同比 Outlays YoY ${fmt(details.fiscalOutlaysChangePct)}` : ''],
    ['行政政策 Administrative', details.admin, [
      details.oilChange30dPct != null && Math.abs(details.oilChange30dPct) >= 20 ? `WTI 30D ${fmt(details.oilChange30dPct)}` : null,
      details.epuTradePercentile != null ? `贸易政策不确定性 Trade EPU P${Number(details.epuTradePercentile).toFixed(0)}` : null,
    ].filter(Boolean).join(' · ')],
  ];

  const subject = `股哨兵示警 Stock Sentinel Alert：当前 ${SIGNAL_LABELS[finalSignal] || finalSignal}`;
  const html = `
    <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px;">
      <h2 style="color: #1a1a1a;">📡 股哨兵示警 Stock Sentinel Alert</h2>
      <p style="font-size: 18px; color: #222;">当前信号 Current signal：<strong>${SIGNAL_LABELS[finalSignal] || finalSignal}</strong></p>
      <h3 style="color: #333; font-size: 14px;">变化原因 What changed</h3>
      <ul style="font-size: 14px; color: #444; line-height: 1.8;">
        ${lines.map(l => `<li>${l}</li>`).join('')}
      </ul>
      <h3 style="color: #333; font-size: 14px;">四维现状 Current positions</h3>
      <table style="font-size: 13px; color: #444; border-collapse: collapse;">
        ${statusRows.map(([label, sig, extra]) => `
          <tr>
            <td style="padding: 4px 12px 4px 0;">${label}</td>
            <td style="padding: 4px 12px 4px 0;"><strong>${SIGNAL_LABELS[sig] || sig || '—'}</strong></td>
            <td style="padding: 4px 0; color: #888;">${extra || ''}</td>
          </tr>`).join('')}
      </table>
      <hr style="border: none; border-top: 1px solid #e5e5e5; margin: 20px 0;" />
      <p style="font-size: 12px; color: #888;">
        本邮件由股哨兵自动发送，登录后可在导航栏关闭提醒。<br/>
        Sent automatically by Stock Sentinel. Log in to toggle alerts in the navbar.
      </p>
      <!--UNSUBSCRIBE-->
    </div>
  `;
  return { subject, html };
}

function dimDetail(dim, d) {
  const fmt = v => (v === null || v === undefined ? null : `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}%`);
  let s = null;
  if (dim === 'fiscal') s = fmt(d.fiscalOutlaysChangePct) && `联邦支出TTM同比 ${fmt(d.fiscalOutlaysChangePct)}`;
  if (dim === 'admin') {
    // 油价事件层归因须复刻 calcAdminSignal 完整护栏（120号，与前端 SignalHero dimDetail 同步修）：
    // 大涨须 EPU 护栏放行且非低位反弹才判 tight；护栏未放行时实际收紧由 EPU 双代理定档，
    // 归因 WTI 是错误归因；大跌（loose 方向）不该出现在收紧维归因里（旧 Math.abs 两者都错归因）
    // 130号迟滞：本归因只在行政维已收紧时调用；处收紧时 calcAdminSignal 的高位门槛为 >75
    // （跌破75才退出），与之同口径——用 80 会把迟滞期内的油价冲击错归因到 EPU
    const guard = d.epuDailyPercentile ?? d.epuTradePercentile;
    const oilTightFired = d.oilChange30dPct != null && d.oilChange30dPct >= 20
      && guard != null && guard > 75 && d.oilLevelLow !== true;
    if (oilTightFired) {
      s = `WTI 30D ${fmt(d.oilChange30dPct)}`;
    } else {
      s = d.epuTradePercentile != null ? `贸易政策不确定性指数近10年百分位 P${Number(d.epuTradePercentile).toFixed(0)}` : null;
    }
  }
  if (dim === 'monetary') s = d.rateChangeBp != null ? `利率变动 ${d.rateChangeBp}bp` : null;
  if (dim === 'aiSupply') s = fmt(d.modelUsageTrendPct) && `模型调用量趋势 ${fmt(d.modelUsageTrendPct)}`;
  return s ? `（${s}）` : '';
}

/**
 * 向所有订阅用户发送示警邮件。失败重试：转防守/转收紧是产品最贵的一类通知，
 * Resend 瞬时抖动不应导致永久漏报（快照已落库，次日 detectSignalChanges 不会再报同一变化）。
 * 对失败的收件人做有限次退避重试；全部失败时以 error 级别记录（可被日志告警捕获）。
 * @param {Array<{email: string}>} subscribers
 * @param {object} payload - 见 buildAlertEmail
 * @returns {Promise<{sent:number, failed:number}>}
 */
export async function sendSignalAlert(subscribers, payload) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || apiKey.startsWith('re_placeholder')) {
    console.warn('[mailer] RESEND_API_KEY not configured, skipping email alerts');
    return { sent: 0, failed: 0 };
  }
  if (isReplica()) {
    console.log(`[mailer] replica instance — subscriber alerts suppressed (${subscribers.length} would have been sent by primary)`);
    return { sent: 0, failed: 0, skippedReplica: true };
  }

  const resend = new Resend(apiKey);
  const { subject, html } = buildAlertEmail(payload);
  // 未在 Resend 验证自有域名前，只能用其测试域发件（且只能发给账号注册邮箱）；
  // 验证域名后改回自有域，如 alerts@stocksentinel.app
  const from = process.env.RESEND_FROM || 'Stock Sentinel <onboarding@resend.dev>';

  let pending = subscribers.slice();
  let sent = 0;
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS && pending.length; attempt++) {
    // 串行发送 + 600ms 间隔：Resend 默认 2 req/s，多订阅者并发发送必撞 429
    const stillFailing = [];
    for (const sub of pending) {
      try {
        const unsub = unsubscribeUrl(sub.email);
        await sendOne(resend, {
          from, to: sub.email, subject,
          // 132号：用显式占位符注入退订链接（旧写法 replace('</div>\n  ') 依赖模板缩进，模板一改就静默失效）
          html: html.includes('<!--UNSUBSCRIBE-->')
            ? html.replace('<!--UNSUBSCRIBE-->', `<p style="font-size: 11px; color: #aaa;"><a href="${unsub}" style="color: #aaa;">退订示警邮件 Unsubscribe</a></p>`)
            : html + `<p style="font-size: 11px; color: #aaa;"><a href="${unsub}" style="color: #aaa;">退订示警邮件 Unsubscribe</a></p>`,
          headers: {
            'List-Unsubscribe': `<${unsub}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        });
        sent++;
      } catch (err) {
        console.warn(`[mailer] send to ${sub.email} failed (attempt ${attempt}):`, err.message);
        stillFailing.push(sub);
      }
      if (pending.length > 1) await new Promise(r => setTimeout(r, 600));
    }
    pending = stillFailing;
    if (pending.length && attempt < MAX_ATTEMPTS) {
      const backoffMs = 1000 * attempt; // 1s, 2s 退避，跨过 Resend 短时抖动
      await new Promise(res => setTimeout(res, backoffMs));
    }
  }

  const failed = pending.length;
  if (failed === subscribers.length && subscribers.length > 0) {
    console.error(`[mailer] ALL ${subscribers.length} alert emails failed after ${MAX_ATTEMPTS} attempts — signal change may go unnotified`);
  } else if (failed > 0) {
    console.warn(`[mailer] ${failed}/${subscribers.length} emails still failed after retries`);
  }
  return { sent, failed };
}

/**
 * S5 执行指令邮件（仅发管理员）：进攻/防守边界变化时的具体操作指令。
 * S5策略（docs/s5-execution-playbook.md）：进入defense=存量TQQQ全部卖出；
 * 退出defense（含到reduce）=立即全额买回。命门是"退出即买回"，故独立成一封高优邮件。
 * @param {object} p - { kind: 'enterDefense'|'exitDefense', from, to, dataDate }
 */
export function buildS5ActionEmail(p) {
  const isEnter = p.kind === 'enterDefense';
  const subject = isEnter
    ? '🔴【S5执行】进入全面防守——存量TQQQ应全部卖出'
    : '🟢【S5执行】防守解除——应立即全额买回TQQQ';
  const action = isEnter
    ? '按 S5 规则：<strong>今日卖出全部 TQQQ 存量转入现金</strong>；本月起新定投资金进入现金储备。<br/><span style="color:#b45309">执行前30秒核对：前端四维卡片数据日期是否新鲜、有无"数据延迟"灰标——升档即时生效而降档需30天确认，数据故障导致的误防守系统无法当天自我纠正。</span>'
    : `按 S5 规则：<strong>今日立即一次性全额买回 TQQQ</strong>（即使当前档位只是恢复到"${SIGNAL_LABELS[p.to] || p.to}"也要买回——等待恢复观望是被回测否决的做法，XIRR 37.0%→18.2%）。历史提示：买回发生在V型反弹中，分批只会越买越贵。<br/><span style="color:#b45309">买回前先查看 S5 执行台的当前目标仓位（CAPE 估值层启用且 &gt;90 分位时为 55% 而非 100%）。</span>`;
  const html = `
    <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px;">
      <h2 style="color: #1a1a1a;">${isEnter ? '🔴' : '🟢'} S5 执行指令 · ${p.dataDate || ''}</h2>
      <p style="font-size: 15px; color: #222;">档位变化：<strong>${SIGNAL_LABELS[p.from] || p.from}</strong> → <strong>${SIGNAL_LABELS[p.to] || p.to}</strong></p>
      <p style="font-size: 15px; color: #222; line-height: 1.7;">${action}</p>
      <p style="font-size: 12px; color: #888; margin-top: 20px;">
        26年日度回测：仅9次此类操作，假信号4次（小额踏空）、真信号5次（躲掉-87%/-50%/-33%/-20%/-19%）——
        "高频小输、低频巨赢"，机械执行是本方案的全部前提。详见 docs/s5-execution-playbook.md。<br/>
        本邮件仅发送给管理员。仅供研究参考，不构成投资建议。
      </p>
    </div>`;
  return { subject, html };
}

/** 发送 S5 执行指令给管理员（单收件人，复用重试语义） */
export async function sendS5ActionAlert(adminEmail, payload) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || apiKey.startsWith('re_placeholder') || !adminEmail) {
    console.warn('[mailer] S5 action alert skipped (no RESEND_API_KEY or admin email)');
    return { sent: 0, failed: 0 };
  }
  const resend = new Resend(apiKey);
  const { subject, html } = buildS5ActionEmail(payload);
  const from = process.env.RESEND_FROM || 'Stock Sentinel <onboarding@resend.dev>';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await sendOne(resend, { from, to: adminEmail, subject, html });
      return { sent: 1, failed: 0 };
    } catch (err) {
      if (attempt === 3) {
        console.error('[mailer] S5 action email failed after 3 attempts:', err.message);
        return { sent: 0, failed: 1 };
      }
      await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
}

/**
 * 运维告警邮件（仅发管理员）：cron 主链路失败时的最后防线。
 * 信号产品的最大运营风险是"静默停摆"——cron 连续失败时前端只会显示越来越旧的
 * dataDate，用户与管理员都无感知。此邮件把静默失败变成显式告警。
 * 复用 S5 邮件的单收件人重试语义；自身失败只记日志（告警系统不能反过来砸主链路）。
 * @param {object} p - { stage, error, dataDate?, snapshotMissing? }
 *   snapshotMissing：只有确认当日快照没生成时才传 true，正文才会写断档
 */
export function buildOpsAlertEmail(p) {
  const title = p.snapshotMissing ? '每日信号更新失败' : '运维通知';
  const instanceTag = isReplica() ? '（replica 本机实例）' : '';
  const footer = p.snapshotMissing
    ? '今日快照未生成，track record 可能出现断档；前端将继续展示旧数据。请检查 Railway 日志与数据源状态。'
    : '详情见 Railway 日志。';
  return {
    subject: `⚠️【股哨兵运维】${p.snapshotMissing ? `${title}：` : ''}${p.stage}`,
    html: `
    <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px;">
      <h2 style="color: #b91c1c;">⚠️ ${title}${instanceTag}</h2>
      <p style="font-size: 14px; color: #222;">环节：<strong>${escapeHtml(p.stage)}</strong></p>
      <p style="font-size: 13px; color: #444; line-height: 1.7;">详情：${escapeHtml(p.error)}</p>
      <p style="font-size: 13px; color: #444;">最新快照日期：${escapeHtml(p.dataDate || '未知')}</p>
      <p style="font-size: 12px; color: #888; margin-top: 16px;">${footer}本邮件仅发送给管理员。</p>
    </div>`,
  };
}

export async function sendOpsAlert(adminEmail, p) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || apiKey.startsWith('re_placeholder') || !adminEmail) {
    console.warn('[mailer] ops alert skipped (no RESEND_API_KEY or admin email)');
    return { sent: 0, failed: 0 };
  }
  const resend = new Resend(apiKey);
  const { subject, html } = buildOpsAlertEmail(p);
  const from = process.env.RESEND_FROM || 'Stock Sentinel <onboarding@resend.dev>';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await sendOne(resend, { from, to: adminEmail, subject, html });
      return { sent: 1, failed: 0 };
    } catch (err) {
      if (attempt === 3) {
        console.error('[mailer] ops alert email failed after 3 attempts:', err.message);
        return { sent: 0, failed: 1 };
      }
      await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
}

/**
 * 通用管理员通知（129号：研究 Agent 预算超限等非"每日信号失败"类告警）。
 * sendOpsAlert 用于信号主链路；研究、日报等增值内容的失败用本函数，标题前缀由 tag 指定。
 * @param {string} adminEmail
 * @param {{subject: string, lines: string[], tag?: string}} p
 */
export async function sendAdminNotice(adminEmail, p) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || apiKey.startsWith('re_placeholder') || !adminEmail) {
    console.warn('[mailer] admin notice skipped (no RESEND_API_KEY or admin email)');
    return { sent: 0, failed: 0 };
  }
  const resend = new Resend(apiKey);
  const instanceTag = isReplica() ? '（replica 本机实例）' : '';
  const html = `
    <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px;">
      <h2 style="color: #b45309;">${escapeHtml(p.subject)}${instanceTag}</h2>
      ${(p.lines || []).map(l => `<p style="font-size: 13px; color: #333; line-height: 1.7;">${escapeHtml(l)}</p>`).join('')}
      <p style="font-size: 12px; color: #888; margin-top: 16px;">本邮件仅发送给管理员。</p>
    </div>`;
  const from = process.env.RESEND_FROM || 'Stock Sentinel <onboarding@resend.dev>';
  try {
    await sendOne(resend, { from, to: adminEmail, subject: `【${p.tag || '股哨兵研究'}】${p.subject}`, html });
    return { sent: 1, failed: 0 };
  } catch (err) {
    console.error('[mailer] admin notice failed:', err.message);
    return { sent: 0, failed: 1 };
  }
}

/**
 * Stripe 付费订阅开通后发送 API key（2026-12-25）。
 * 明文 key 只在签发时出现一次，邮件发送失败由调用方转交管理员人工送达。
 */
export async function sendApiKeyEmail(to, { key, tier }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey || apiKey.startsWith('re_placeholder') || !to) {
    console.warn('[mailer] api key email skipped (no RESEND_API_KEY or recipient)');
    return { sent: 0, failed: 0 };
  }
  const resend = new Resend(apiKey);
  const from = process.env.RESEND_FROM || 'Stock Sentinel <onboarding@resend.dev>';
  const base = process.env.BACKEND_PUBLIC_URL || 'https://api.stocksentinel.sheldontek.com';
  const html = `
    <div style="font-family: -apple-system, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px;">
      <h2 style="color: #1e9e6a;">股哨兵订阅已开通 · Subscription activated</h2>
      <p style="font-size: 14px; color: #222;">档位 Tier：<strong>${escapeHtml(tier)}</strong></p>
      <p style="font-size: 13px; color: #444; line-height: 1.7;">你的 API key（请妥善保存；遗失可在网站「定价」页重置）：</p>
      <pre style="background: #f3f4f6; padding: 12px; border-radius: 8px; font-size: 13px; word-break: break-all;">${escapeHtml(key)}</pre>
      <p style="font-size: 13px; color: #444; line-height: 1.7;">
        用法：请求头 <code>X-API-Key: ${escapeHtml(key.slice(0, 12))}…</code><br>
        REST API: ${escapeHtml(base)}/v1/signal<br>
        远程 MCP: ${escapeHtml(base)}/mcp
      </p>
      <p style="font-size: 12px; color: #888; margin-top: 16px;">订阅到期后配额自动降为 Free 档，续费即恢复。仅供研究参考，不构成投资建议。</p>
    </div>`;
  const instanceTag = isReplica() ? '（replica 本机实例）' : '';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await sendOne(resend, { from, to, subject: `【股哨兵】订阅已开通，你的 API key${instanceTag}`, html });
      return { sent: 1, failed: 0 };
    } catch (err) {
      if (attempt === 3) {
        console.error('[mailer] api key email failed after 3 attempts:', err.message);
        return { sent: 0, failed: 1 };
      }
      await new Promise(r => setTimeout(r, 1000 * attempt));
    }
  }
}
