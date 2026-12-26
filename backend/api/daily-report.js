// AI 日报：每日 cron 后用 LLM 把当日信号快照写成中英双语解读（获客内容引擎）
// 经 OpenRouter 调用（复用已有 OPENROUTER_API_KEY）。模型按用户 2026-10-21 定的优先级自动选（research/models.js：
// 最新 Claude Opus/Fable → 最新 Grok，区域受限自动换下一个）；AI_REPORT_MODEL 可显式指定，但只认 Claude / Grok，其他模型忽略
// 失败静默跳过——日报是增值内容，不能影响信号主链路
import axios from 'axios';
import { saveDailyReport } from '../utils/storage.js';
import { sendAdminNotice } from '../utils/mailer.js';
import { resolveModel, isAllowedModel, providerFor } from '../research/models.js';

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

const SIGNAL_CN = { attack: '进攻', neutral: '观望', reduce: '减仓观望', defense: '防守', loose: '宽松', tight: '收紧' };

// 导出供单测锁定格式（127号：货币行必须带取值来源，否则 LLM 会把"Fed 声明值"
// 误当成"FRED 序列值"，在"距进攻还差什么"的解读里给出错误的时效性判断）
export function buildFacts(payload) {
  const i = payload.indicators || {};
  const fmt = (v, d = 1) => (v === null || v === undefined ? '无数据' : Number(v).toFixed(d));
  return [
    `最终信号: ${SIGNAL_CN[payload.finalSignal] || payload.finalSignal}`,
    `四维: AI供需=${SIGNAL_CN[payload.aiSupplySignal]}，货币=${SIGNAL_CN[payload.monetarySignal]}，财政=${SIGNAL_CN[payload.fiscalSignal]}，行政=${SIGNAL_CN[payload.adminSignal]}`,
    `AI供需: 模型调用量趋势${fmt(i.modelUsageTrendPct)}%，云厂商capex滚动4季同比${fmt(i.capexYoY)}%${i.capexQtrYoY != null ? `（最新单季${i.capexQtrEnd || ''}同比${fmt(i.capexQtrYoY)}%，单季先于TTM反映拐点）` : ''}，半导体产出同比${fmt(i.semiIpYoy)}%${i.aiBubbleWarning ? '，⚠️泡沫预警触发' : ''}`,
    // 127号：货币行须带取值来源与决议日——决议当晚利率取自 Fed 官方声明（FRED 日更序列
    // 要到次一工作日才有新台阶），不带这个标注时 LLM 会把"声明值"误读成"序列值"，
    // 进而在"距进攻还差什么"的解读里给出错误的时效性判断
    `货币: 联邦基金利率${fmt(i.rate, 2)}%${i.ratePrev != null ? `（上次决议前${fmt(i.ratePrev, 2)}%，本次${Number(i.rate) - Number(i.ratePrev) > 0 ? '加息' : Number(i.rate) - Number(i.ratePrev) < 0 ? '降息' : '按兵不动'}）` : ''}${i.rateSource === 'fed_statement' ? '【取自Fed官方声明，FRED序列尚未更新】' : ''}${i.rateDecisionDate ? `（决议日${i.rateDecisionDate}）` : ''}，资产负债表状态=${i.balanceSheetStatus || '无数据'}，萨姆值${fmt(i.sahmValue, 2)}${i.sahmLockActive ? '（萨姆锁激活）' : ''}${i.reactiveAdjustmentLockActive ? '（应对式调整锁激活）' : ''}`,
    `财政: 联邦支出TTM同比${fmt(i.fiscalOutlaysChangePct)}%`,
    `行政: WTI 30天${fmt(i.oilChange30dPct)}%（${i.oilSource || '无数据'}），日频EPU百分位${fmt(i.epuDailyPercentile, 0)}，贸易EPU百分位${fmt(i.epuTradePercentile, 0)}`,
    `判定规则: 进攻(非对称)=AI供需宽松+货币/财政/行政均不收紧(中性即可)+无锁+三否决器均未触发(①曲线:10y−3m近63个交易日中倒挂≥51天;②信用利差:Baa−10y 90日走阔≥+60bp;③实际利率:政策利率−12M截尾PCE≥1.5%——任一触发降为观望)；仅单维收紧=减仓观望；双维以上收紧或锁激活=全面防守(纯货币+财政共振只到减仓；上升趋势中树驱动与萨姆锁驱动的防守降级为减仓；趋势地板:跌破10月SMA时最终档位至少减仓观望)`,
  ].join('\n');
}

function parseJsonLoose(text) {
  const cleaned = String(text).replace(/```json|```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end < 0) throw new Error('no JSON object in LLM output');
  return JSON.parse(cleaned.slice(start, end + 1));
}

// 日报最终失败时通知管理员，同一数据日只发一次（启动跑、补跑、21:00 任务会重复触发）
let noticedDate = null;
async function notifyFailure(date, err) {
  if (noticedDate === date) return;
  const noCredit = err?.response?.status === 402;
  const result = await sendAdminNotice(process.env.ADMIN_EMAIL, {
    tag: '股哨兵日报',
    subject: noCredit ? 'AI 日报未生成：OpenRouter 额度用尽' : 'AI 日报未生成',
    lines: [
      `数据日期 ${date}。信号快照与档位判定不受影响。`,
      `错误：${String(err?.message || err).slice(0, 300)}`,
      noCredit ? '请到 openrouter.ai/settings/credits 充值；充值后下一次每日任务会自动恢复。' : '下一次每日任务会自动重试。',
    ],
  }).catch(() => null);
  // 132号：发送失败（mailer 不抛错，返回 {failed:1}）不落去重标记，下次触发仍会尝试通知
  if (result && !result.failed) noticedDate = date;
}
export function _resetReportNotice() { noticedDate = null; }

/**
 * 生成并保存当日日报；成功返回 {zh, en}，任何失败返回 null（不抛）
 * LLM 偶发输出非 JSON（实测 2026-07-17/19/20 三次），失败自动重试一次
 */
export async function generateDailyReport(payload, attempt = 1) {
  // 132号：OpenRouter key 或本机 Claude 网关任一配置即可生成（resolveModel 会选可用模型）
  const llmConfigured = !!process.env.OPENROUTER_API_KEY
    || !!(process.env.CLAUDE_GATEWAY_URL && process.env.CLAUDE_GATEWAY_KEY);
  if (!llmConfigured || !payload) return null;

  try {
    // 选模型也在 try 内：它会发网络请求，抛出会让 cron 后面的数据库备份跑不到
    const pinned = process.env.AI_REPORT_MODEL;
    const model = pinned && isAllowedModel(pinned) ? pinned : (await resolveModel()).id;
    const p = providerFor(model); // OpenRouter 或 Claude 网关（gateway:前缀）
    const res = await axios.post(p.url, {
      model: p.model,
      messages: [
        {
          role: 'system',
          content: '你是严谨的金融数据编辑。基于给定的信号系统输出撰写客观的每日解读，只陈述数据与系统判定逻辑，不做预测、不给出买卖建议、不使用煽动性措辞。',
        },
        {
          role: 'user',
          content: `以下是美股进攻/防守信号系统今日（${payload.dataDate}）的输出：\n\n${buildFacts(payload)}\n\n请输出 JSON（只输出JSON，无其他文字）：{"zh": "中文日报", "en": "English daily brief"}。每种语言120~180字：第一句给出今日档位；然后解释是哪些维度、什么数据导致了这个档位；指出距离进攻档还差什么条件（或防守由什么触发）；最后一句固定为免责声明（中文"本内容仅供研究参考，不构成投资建议。"/英文"For research reference only, not investment advice."）。`,
        },
      ],
      temperature: 0.3,
      // 必设：不设时 OpenRouter 按模型最大值(65536)预扣余额校验，免费额度账户直接 402
      // ——此前 7-17/19/20 三天日报失败的"no JSON object in LLM output"正是这个 402 被吞
      max_tokens: 1200,
    }, {
      headers: { Authorization: `Bearer ${p.key}` },
      timeout: 60000,
    });

    const text = res.data?.choices?.[0]?.message?.content;
    const { zh, en } = parseJsonLoose(text);
    if (!zh || !en) throw new Error('missing zh/en in LLM output');

    await saveDailyReport({ date: payload.dataDate, contentZh: zh, contentEn: en, model });
    console.log(`[daily-report] generated for ${payload.dataDate} via ${model}`);
    return { zh, en };
  } catch (err) {
    console.warn(`[daily-report] generation failed (attempt ${attempt}):`, err?.message || String(err).slice(0, 120));
    // 额度用尽重试无意义
    if (attempt < 2 && err?.response?.status !== 402) return generateDailyReport(payload, attempt + 1);
    await notifyFailure(payload.dataDate, err);
    return null;
  }
}
