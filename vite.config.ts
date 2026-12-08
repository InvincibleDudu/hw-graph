import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    proxy: {
      '/lhm-api': {
        target: 'http://localhost:8085',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/lhm-api/, ''),
      },
    },
  },
});
