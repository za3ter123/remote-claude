import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vitest config lives here too (test block); build stays default.
export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'node',
  },
});
