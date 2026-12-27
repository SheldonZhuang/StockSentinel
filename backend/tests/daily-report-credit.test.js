// 2026-12-24：OpenRouter 额度用尽（402）时，模型探测在日报的 try 之外抛出，
// 冒泡成"整次 cron 失败"，后面的数据库备份连续 4 天没跑。日报的约定是"任何失败返回 null"。
import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';

vi.mock('axios');
const { sendAdminNotice, saveDailyReport } = vi.hoisted(() => ({
  sendAdminNotice: vi.fn().mockResolvedValue({ sent: 1, failed: 0 }),
  saveDailyReport: vi.fn().mockResolvedValue(),
}));
vi.mock('../utils/mailer.js', () => ({ sendAdminNotice }));
vi.mock('../utils/storage.js', () => ({ saveDailyReport }));
const { generateDailyReport, _resetReportNotice } = await import('../api/daily-report.js');
const { resolveModel, _resetModelCache } = await import('../research/models.js');

const payload = { dataDate: '2026-12-23', finalSignal: 'defense', indicators: {} };
const model = id => ({ id, created: 1, supported_parameters: ['tools'], pricing: { prompt: '0.000002', completion: '0.000006' } });
const httpError = status => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: {} } });

beforeEach(() => {
  vi.clearAllMocks();
  axios.get.mockReset();
  axios.post.mockReset();
  _resetModelCache();
  _resetReportNotice();
  process.env.OPENROUTER_API_KEY = 'k';
  for (const k of ['AI_REPORT_MODEL', 'RESEARCH_MODEL', 'CLAUDE_GATEWAY_URL', 'CLAUDE_GATEWAY_KEY']) delete process.env[k];
  axios.get.mockResolvedValue({ data: { data: [{ ...model('anthropic/claude-opus-5.5'), created: 900 }, { ...model('x-ai/grok-4.7'), created: 300 }, { ...model('x-ai/grok-4.3'), created: 200, pricing: { prompt: '0.00000125', completion: '0.0000025' } }] } });
});

describe('额度用尽（402）', () => {
  it('日报返回 null 不抛，不重试，并给管理员发一封写明额度的通知', async () => {
    axios.post.mockRejectedValue(httpError(402));
    await expect(generateDailyReport(payload)).resolves.toBeNull();
    expect(axios.get).toHaveBeenCalledTimes(1);
    expect(sendAdminNotice).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sendAdminNotice.mock.calls[0][1])).toMatch(/额度/);
  });

  it('同一天的日报重复失败只通知一次', async () => {
    axios.post.mockRejectedValue(httpError(402));
    await generateDailyReport(payload);
    await generateDailyReport(payload);
    expect(sendAdminNotice).toHaveBeenCalledTimes(1);
  });

  it('模型列表接口出错也不抛', async () => {
    axios.get.mockRejectedValue(new Error('ETIMEDOUT'));
    await expect(generateDailyReport(payload)).resolves.toBeNull();
    expect(axios.get).toHaveBeenCalledTimes(2);
  });

  it('日报用 Grok 便宜档（tier=value），不会选 Claude', async () => {
    axios.post.mockResolvedValue({ data: { choices: [{ message: { content: JSON.stringify({ zh: '中文日报', en: 'English brief' }) } }] } });
    await expect(generateDailyReport(payload)).resolves.toEqual({ zh: '中文日报', en: 'English brief' });
    expect(axios.post.mock.calls[0][1].model).toBe('x-ai/grok-4.3');
  });

  it('resolveModel：402 且没有后备档可试时的错误保留 402；配了 Claude 网关也不会再去试', async () => {
    axios.get.mockResolvedValue({ data: { data: [model('x-ai/grok-4.7')] } });
    axios.post.mockRejectedValue(httpError(402));
    process.env.CLAUDE_GATEWAY_URL = 'https://gw.example';
    process.env.CLAUDE_GATEWAY_KEY = 'g';
    await expect(resolveModel()).rejects.toMatchObject({ response: { status: 402 } });
    expect(axios.post.mock.calls.every(c => String(c[0]).includes('openrouter'))).toBe(true);
  });
});
