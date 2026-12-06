import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    // The tab parser (alphaTab) is about 1.3 MB and is loaded only on import.
    chunkSizeWarningLimit: 1500,
  },
});
