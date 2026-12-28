import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 未匹配任何文件或路由的请求由 Vercel 返回 404.html 并带 404 状态码；
// 内容与 index.html 相同，前端路由随后渲染本地化的 404 页
let outDir = 'dist';
const SITE = 'https://stocksentinel.org';

// 128号：公开子页静态预渲染。此前 /track-record、/pricing、/research 返回的都是首页 index.html
// （canonical/og:url/标题全指首页），sitemap 却把它们当独立页提交，搜索引擎会判为首页重复页。
// 构建时为每个公开路由写一份带独立 title/description/canonical/og:url 的 <route>/index.html，
// Vercel 优先出静态文件，rewrite 只兜底其余路径。
const SEO_PAGES = {
  'track-record': {
    title: '信号存档 Track Record — 股哨兵',
    desc: '股哨兵公开信号存档：每日进攻/防守档位与四维数据全量归档，更正留痕，任何人可核对。仅供研究参考，不构成投资建议。',
  },
  pricing: {
    title: '定价 — 股哨兵',
    desc: '股哨兵定价：Free / Pro / Builder / Enterprise 与 RapidAPI 方案，开放 REST API、MCP Server 与公司研究问答。',
  },
  research: {
    title: '公司研究笔记 — 股哨兵',
    desc: '股哨兵公司研究笔记：基于 SEC 申报自动生成，每条陈述附出处，数字来自 XBRL 或程序解析的财报表格。',
  },
};
const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const emitPages = {
  name: 'emit-seo-pages',
  apply: 'build',
  configResolved(c) { outDir = resolve(c.root, c.build.outDir); },
  closeBundle() {
    const indexPath = resolve(outDir, 'index.html');
    const base = readFileSync(indexPath, 'utf8');
    // 2026-12-28：GSC 报「重复网页/Google 选择的规范网页与用户指定的不同」。
    // 404.html 与 /login 不应被收录：加 noindex，避免它们以首页 canonical 进入索引。
    const noindex = html => html.replace('</head>', '    <meta name="robots" content="noindex" />\n  </head>');
    writeFileSync(resolve(outDir, '404.html'), noindex(base));
    // /login 与 /admin：noindex + 各自的 canonical/og:url（此前 /admin 只有响应头，HTML 里 canonical 指首页）
    for (const [route, title] of [['login', '登录 — 股哨兵'], ['admin', '后台管理 — 股哨兵']]) {
      const url = `${SITE}/${route}`;
      const html = noindex(base)
        .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
        .replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`)
        .replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${url}$2`)
        .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${esc(title)}$2`)
        .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${esc(title)}$2`);
      mkdirSync(resolve(outDir, route), { recursive: true });
      writeFileSync(resolve(outDir, route, 'index.html'), html);
    }
    for (const [route, meta] of Object.entries(SEO_PAGES)) {
      const url = `${SITE}/${route}`;
      const html = base
        .replace(/<title>[^<]*<\/title>/, `<title>${esc(meta.title)}</title>`)
        .replace(/(<meta name="description" content=")[^"]*(")/, `$1${esc(meta.desc)}$2`)
        .replace(/(<link rel="canonical" href=")[^"]*(")/, `$1${url}$2`)
        .replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${url}$2`)
        .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${esc(meta.title)}$2`)
        .replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${esc(meta.desc)}$2`)
        .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${esc(meta.title)}$2`);
      mkdirSync(resolve(outDir, route), { recursive: true });
      writeFileSync(resolve(outDir, route, 'index.html'), html);
    }
  },
};

export default defineConfig({
  plugins: [vue(), emitPages],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
      // 开放API（/v1/backtest/summary 等）与 /api 同一后端
      '/v1': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
});
