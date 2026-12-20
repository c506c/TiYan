import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        // 拆分体积较大的第三方依赖，避免生成单个近 1MB 的入口 chunk。
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (/katex/i.test(id)) return 'vendor-katex';
          if (/pdfjs-dist|pdf-lib/i.test(id)) return 'vendor-pdf';
          if (/react|react-dom|scheduler/i.test(id)) return 'vendor-react';
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3099',
        changeOrigin: true,
      },
    },
  },
});
