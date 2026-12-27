import { defineConfig } from 'vite';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@wtrmlnv1/chartmln': path.resolve(__dirname, '../web/src/index.ts'),
    },
  },
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        smallCharts: path.resolve(__dirname, 'small-charts.html'),
      },
    },
  },
  server: {
    port: 5173,
    open: false,
  },
});
