import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.dirname(fileURLToPath(import.meta.url));
export default defineConfig({
    root: dir,
    plugins: [react()],
    resolve: { preserveSymlinks: true },
    server: { hmr: false, port: 4699, strictPort: true, fs: { strict: false } },
    optimizeDeps: { include: ['react', 'react-dom', 'react-dom/client'] },
});
