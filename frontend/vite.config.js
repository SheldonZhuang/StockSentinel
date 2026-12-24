import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { copyFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 未匹配任何文件或路由的请求由 Vercel 返回 404.html 并带 404 状态码；
// 内容与 index.html 相同，前端路由随后渲染本地化的 404 页
let outDir = 'dist';
const notFoundPage = {
  name: 'emit-404-html',
  apply: 'build',
  configResolved(c) { outDir = resolve(c.root, c.build.outDir); },
  closeBundle() { copyFileSync(resolve(outDir, 'index.html'), resolve(outDir, '404.html')); },
};

export default defineConfig({
  plugins: [vue(), notFoundPage],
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
