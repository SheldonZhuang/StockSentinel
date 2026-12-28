// 模型选择（用户 2026-12-27：Claude 不可用，去掉 Claude，只用 Grok 系列，按任务分 top / value 两档）
import { describe, it, expect, vi, beforeEach } from 'vitest';
import axios from 'axios';

vi.mock('axios');
const { buildCandidates, resolveModel, resolveOpenRouterModel, providerFor, isAllowedModel, _resetModelCache } = await import('../research/models.js');

const m = (id, created, tools = true, prompt = '0.000002', completion = '0.000006') => ({ id, created, supported_parameters: tools ? ['tools'] : [], pricing: { prompt, completion } });
const OR = [
  m('anthropic/claude-opus-5.5', 200, true, '0.000004', '0.00002'), m('anthropic/claude-fable-5.1', 210, true, '0.00001', '0.00005'),
  m('x-ai/grok-4.20', 150, true, '0.00000125', '0.0000025'), m('x-ai/grok-4.3', 170, true, '0.00000125', '0.0000025'),
  m('x-ai/grok-4.6', 180, true, '0.000002', '0.000006'), m('x-ai/grok-4.7', 190, true, '0.000002', '0.000006'),
  m('x-ai/grok-4.7:batch', 195, true, '0.0000016', '0.0000048'),
  m('x-ai/grok-4.20-multi-agent', 300, false, '0.00000125', '0.0000025'), m('deepseek/deepseek-v3.2', 999),
];
const err402 = Object.assign(new Error('402'), { response: { status: 402, data: { error: { message: 'Insufficient credits' } } } });
const err404 = Object.assign(new Error('404'), { response: { status: 404, data: { error: { message: 'Grok 4 is deprecated' } } } });

beforeEach(() => {
  axios.get.mockReset();
  axios.post.mockReset();
  _resetModelCache();
  process.env.OPENROUTER_API_KEY = 'k';
  delete process.env.RESEARCH_MODEL;
  delete process.env.CLAUDE_GATEWAY_URL;
  delete process.env.CLAUDE_GATEWAY_KEY;
});

describe('buildCandidates', () => {
  it('top：最新 Grok 在前、便宜档在后；只剩 Grok，排除 batch / 无工具 / 其他厂商 / Claude', () => {
    expect(buildCandidates(OR).map(c => c.id)).toEqual(['x-ai/grok-4.7', 'x-ai/grok-4.3']);
    expect(buildCandidates(OR)[0].price).toEqual({ in: 2, out: 6 });
  });

  it('value：近期最便宜的 Grok（输出 ≤ $3/M）在前；没有便宜档时只留 top', () => {
    expect(buildCandidates(OR, 'value').map(c => c.id)).toEqual(['x-ai/grok-4.3', 'x-ai/grok-4.7']);
    const onlyExpensive = OR.filter(x => !x.id.startsWith('x-ai/grok-4.3') && !x.id.startsWith('x-ai/grok-4.20'));
    expect(buildCandidates(onlyExpensive, 'value').map(c => c.id)).toEqual(['x-ai/grok-4.7']);
  });

  it('没有任何 Grok → 空列表；OpenRouter Claude 再多也不进候选', () => {
    expect(buildCandidates(OR.filter(x => !x.id.startsWith('x-ai/')))).toEqual([]);
  });
});

describe('providerFor', () => {
  it('全部走 OpenRouter；即使配了 Claude 网关也不再用', () => {
    process.env.CLAUDE_GATEWAY_URL = 'https://gw.example/';
    process.env.CLAUDE_GATEWAY_KEY = 'g';
    expect(providerFor('x-ai/grok-4.7')).toMatchObject({ provider: 'openrouter', url: 'https://openrouter.ai/api/v1/chat/completions', key: 'k', model: 'x-ai/grok-4.7' });
  });
});

describe('resolveModel', () => {
  it('默认 top → 最新 Grok；tier=value → 便宜档', async () => {
    axios.get.mockResolvedValue({ data: { data: OR } });
    axios.post.mockResolvedValue({ data: {} });
    expect((await resolveModel()).id).toBe('x-ai/grok-4.7');
    expect((await resolveModel({ tier: 'value' })).id).toBe('x-ai/grok-4.3');
    expect((await resolveOpenRouterModel()).provider).toBe('openrouter');
  });

  it('首选不可用（404 已弃用）→ 换下一个候选并记入 tried', async () => {
    axios.get.mockResolvedValue({ data: { data: OR } });
    axios.post.mockImplementation(async (url, body) => { if (body.model === 'x-ai/grok-4.3') throw err404; return { data: {} }; });
    const r = await resolveModel({ tier: 'value' });
    expect(r.id).toBe('x-ai/grok-4.7');
    expect(r.tried.map(t => t.id)).toEqual(['x-ai/grok-4.3']);
  });

  it('网络错误不当成"不可用"，直接抛出；全部不可用时错误保留 402 供 wiki/agent 立即停', async () => {
    axios.get.mockResolvedValue({ data: { data: OR } });
    axios.post.mockRejectedValue(Object.assign(new Error('ECONNRESET'), { code: 'ECONNRESET' }));
    await expect(resolveModel()).rejects.toThrow('ECONNRESET');
    _resetModelCache();
    axios.post.mockRejectedValue(err402);
    await expect(resolveModel()).rejects.toMatchObject({ response: { status: 402 } });
    await expect(resolveModel({ tier: 'value', force: true })).rejects.toThrow(/no model available.*grok-4\.3.*grok-4\.7/);
  });

  it('没有 OPENROUTER_API_KEY → 明确报错，不再走 Claude 网关', async () => {
    delete process.env.OPENROUTER_API_KEY;
    process.env.CLAUDE_GATEWAY_URL = 'https://gw.example';
    process.env.CLAUDE_GATEWAY_KEY = 'gk';
    await expect(resolveModel()).rejects.toThrow(/OPENROUTER_API_KEY not set/);
    expect(axios.get).not.toHaveBeenCalled();
  });

  it('只允许 Grok：Claude、其他厂商、batch 一律拒绝；RESEARCH_MODEL 指定其他模型也拒绝', async () => {
    for (const id of ['x-ai/grok-4.7', 'x-ai/grok-4.3', 'openrouter:x-ai/grok-4.7']) expect(isAllowedModel(id)).toBe(true);
    for (const id of ['anthropic/claude-opus-5.5', 'gateway:claude-opus-5-5', 'x-ai/grok-4.7:batch', 'deepseek/deepseek-v3.2', 'z-ai/glm-5.3-prime', 'minimax/minimax-m2', 'qwen/qwen3-max', 'openrouter/auto', '']) {
      expect(isAllowedModel(id)).toBe(false);
    }
    process.env.RESEARCH_MODEL = 'anthropic/claude-opus-5.5';
    axios.get.mockResolvedValue({ data: { data: OR } });
    await expect(resolveModel()).rejects.toThrow(/not allowed/);
  });

  it('providerFor 剥掉 openrouter: 前缀，避免把前缀原样发给 OpenRouter（2026-12-28）', async () => {
    const { providerFor } = await import('../research/models.js');
    expect(providerFor('openrouter:x-ai/grok-4.7').model).toBe('x-ai/grok-4.7');
    expect(providerFor('x-ai/grok-4.7').model).toBe('x-ai/grok-4.7');
  });

  it('RESEARCH_MODEL 带 openrouter: 前缀也能钉住对应模型（128号）', async () => {
    process.env.RESEARCH_MODEL = 'openrouter:x-ai/grok-4.3';
    axios.get.mockResolvedValue({ data: { data: OR } });
    axios.post.mockResolvedValue({ data: {} });
    const r = await resolveModel();
    expect(r.id).toBe('x-ai/grok-4.3');
  });
});
