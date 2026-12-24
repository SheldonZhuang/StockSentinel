// server.js 不被任何单测 import（顶层会监听端口并跑管道），漏导入只会在线上运行时才崩。
// 2026-12-25 实测：漏导入 resolveMonetarySignal 时 900 多项单测全绿，每日更新却直接 ReferenceError。
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const root = path.resolve(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

describe('server.js 导入完整性', () => {
  it('用到的本地模块导出都已导入', () => {
    const imported = new Set();
    const exported = new Set();
    for (const [, names, file] of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'(\.\/[^']+)'/g)) {
      names.split(',').map(s => s.trim().split(/\s+as\s+/).pop()).filter(Boolean).forEach(n => imported.add(n));
      const mod = fs.readFileSync(path.join(root, file), 'utf8');
      for (const [, n] of mod.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)) exported.add(n);
    }
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const defined = new Set([...code.matchAll(/(?:function|const|let)\s+(\w+)/g)].map(m => m[1]));
    const missing = [...exported].filter(n => !imported.has(n) && !defined.has(n) && new RegExp(`(?<![.\\w])${n}\\(`).test(code));
    expect(missing).toEqual([]);
  });
});
