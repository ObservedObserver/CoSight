import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// Hands film.json to the page (dev server only).
import videoKit from '{{kitName}}/vite';

// Graphics are drawn from the virtual clock, so hot reloading is off (a reload is exact).
export default defineConfig({
    plugins: [react(), videoKit()],
    server: { hmr: false },
    optimizeDeps: { include: ['react', 'react-dom', 'react-dom/client'] },
});
