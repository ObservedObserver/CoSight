import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// The review page, its notes and the round-to-round comparison are served by this plugin (dev server only).
import videoKit from '{{kitName}}/vite';

// The page is the film: every frame is drawn from the virtual clock, so hot reloading is off (a reload is exact).
export default defineConfig({
    plugins: [react(), videoKit()],
    server: { hmr: false },
    optimizeDeps: { include: ['react', 'react-dom', 'react-dom/client'] },
});
