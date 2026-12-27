// 135号：瓶颈自动线索——按环节汇总与排序；文件不存在返回 null
import { describe, it, expect } from 'vitest';
import fs from 'fs'; import os from 'os'; import path from 'path';
const { summarize, loadBottleneckEvidence, evidenceFile, PHRASES } = await import('../api/bottleneck-evidence.js');

describe('bottleneck evidence', () => {
  it('按环节汇总命中数并排序，保留每个标的的示例', () => {
    const rows = [
      { stage: 'cloud', ticker: 'MSFT', hits: 1, examples: [{ phrase: 'lead times' }] },
      { stage: 'optical', ticker: 'COHR', hits: 3, examples: [{ phrase: 'capacity constrained' }, { phrase: 'lead times' }, { phrase: 'sold out' }] },
      { stage: 'optical', ticker: 'LITE', hits: 0, examples: [] },
      { stage: 'chip', ticker: 'NVDA', hits: 1, examples: [] },
    ];
    const s = summarize(rows);
    // 同为 1 次命中时按链条顺序（cloud 在 chip 前）
    expect(s.map(x => x.key).slice(0, 3)).toEqual(['optical', 'cloud', 'chip']);
    expect(s[0]).toMatchObject({ hits: 3, tickersHit: 1, rank: 1 });
    expect(s[0].tickers[0].examples).toHaveLength(3);
    expect(s.reduce((n, x) => n + x.tickers.length, 0)).toBe(4);
  });
  it('只含英文短语白名单，不含中文或通配符', () => {
    for (const p of PHRASES) expect(p).toMatch(/^"[a-z ]+"$/);
  });
  it('文件不存在返回 null', () => {
    expect(loadBottleneckEvidence(path.join(os.tmpdir(), 'no-such-dir-xyz', 'x.db'))).toBeNull();
    expect(evidenceFile('/a/b/x.db')).toBe(path.join('/a/b', 'bottleneck-evidence.json'));
  });
});

describe('refreshBottleneckEvidence 查询失败', () => {
  it('SEC 返回异常时抛错、不写文件（不能把失败当成 0 次命中）', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bn-'));
    vi.stubEnv('DB_PATH', path.join(dir, 'x.db'));
    vi.doMock('../utils/edgar-client.js', () => ({ EDGAR_HEADERS: {}, tickerToCik: async () => '1', edgarGet: async () => ({ data: {} }) }));
    const m = await import('../api/bottleneck-evidence.js');
    await expect(m.refreshBottleneckEvidence()).rejects.toThrow(/scan incomplete/);
    expect(fs.existsSync(path.join(dir, 'bottleneck-evidence.json'))).toBe(false);
    vi.doUnmock('../utils/edgar-client.js'); vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true });
  });
});
