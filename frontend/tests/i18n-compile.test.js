// 128号：七种语言的全部文案都要能被 vue-i18n 运行时编译。
// 126号踩过：文案里出现裸 @（邮箱地址）会抛 Invalid linked format，页面直接渲染失败；
// 这里逐语言、逐 key 调 t()，把编译错误挡在测试里，顺带检查占位符在各语言间一致。
import { describe, it, expect } from 'vitest';
import zh from '../src/i18n/locales/zh.json';
import en from '../src/i18n/locales/en.json';
import fr from '../src/i18n/locales/fr.json';
import de from '../src/i18n/locales/de.json';
import es from '../src/i18n/locales/es.json';
import ja from '../src/i18n/locales/ja.json';
import ko from '../src/i18n/locales/ko.json';
import { i18n } from '../src/i18n/index.js';

const LOCALES = { zh, en, fr, de, es, ja, ko };

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

const FLAT = Object.fromEntries(Object.entries(LOCALES).map(([l, m]) => [l, flatten(m)]));
const placeholders = s => [...String(s).matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort().join(',');

describe('i18n messages compile in every locale', () => {
  it('every key in every locale compiles and renders without error', () => {
    const failures = [];
    for (const lang of Object.keys(LOCALES)) {
      i18n.global.locale.value = lang;
      for (const key of Object.keys(FLAT[lang])) {
        try {
          const out = i18n.global.t(key);
          if (typeof out !== 'string' || out === key) failures.push(`${lang}:${key} -> ${out}`);
        } catch (e) {
          failures.push(`${lang}:${key} -> ${e.message}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it('no message leaves a raw linked-format token such as a bare @', () => {
    const bad = [];
    for (const lang of Object.keys(LOCALES)) {
      for (const [key, val] of Object.entries(FLAT[lang])) {
        if (typeof val === 'string' && /[A-Za-z0-9._%+-]@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(val)) bad.push(`${lang}:${key}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('key sets and placeholders match zh in every locale', () => {
    const base = FLAT.zh;
    const problems = [];
    for (const lang of Object.keys(LOCALES)) {
      if (lang === 'zh') continue;
      for (const key of Object.keys(base)) {
        if (!(key in FLAT[lang])) { problems.push(`${lang} missing ${key}`); continue; }
        // 不同语言数字单位不同（zh 用 {yi}、en 用 {bn}），允许各语言各取所需；
        // 但只能用 zh/en 已声明过的占位符，且原文有占位符时译文不能丢
        const allowed = new Set([...placeholders(base[key]).split(','), ...placeholders(FLAT.en[key]).split(',')].filter(Boolean));
        const got = placeholders(FLAT[lang][key]).split(',').filter(Boolean);
        if (allowed.size && !got.length) problems.push(`${lang} lost placeholder ${key}`);
        for (const ph of got) if (!allowed.has(ph)) problems.push(`${lang} unknown placeholder {${ph}} in ${key}`);
      }
      for (const key of Object.keys(FLAT[lang])) if (!(key in base)) problems.push(`${lang} extra ${key}`);
    }
    expect(problems).toEqual([]);
  });
});
