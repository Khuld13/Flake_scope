import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// .env / .env.local live in the repository root (one level above client/).
const envDir = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
  envDir,
  plugins: [react()]
});
