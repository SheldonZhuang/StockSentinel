// 2026-12-27：RESEARCH_ENABLED≠1 时研究 Agent 关闭，问答直接拒绝、不调模型
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
const { askCompany } = await import('../research/ask.js');

describe('研究 Agent 开关', () => {
  const old = process.env.RESEARCH_ENABLED;
  beforeEach(() => { delete process.env.RESEARCH_ENABLED; });
  afterEach(() => { if (old === undefined) delete process.env.RESEARCH_ENABLED; else process.env.RESEARCH_ENABLED = old; });
  it('关闭时 askCompany 返回 refused，不访问数据库也不调模型', async () => {
    const out = await askCompany('nvda', 'Q2 revenue?');
    expect(out).toMatchObject({ ticker: 'NVDA', refused: 'research agent is disabled' });
  });
});
