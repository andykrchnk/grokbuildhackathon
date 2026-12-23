import { fileURLToPath } from 'node:url';

import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// Keep the browser's Host header: the server refuses writes whose Origin names another host.
// xfwd tells the server where a request really came from, also when Vite is opened to the network.
const api = { target: process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:3001', changeOrigin: false, xfwd: true };

export default defineConfig({
    // `pnpm dev` and `pnpm dev:local` can run together: neither replaces the other's prepared modules.
    cacheDir: process.env.API_PROXY_TARGET ? 'node_modules/.vite-local' : undefined,
    server: {
        // By default Vite hands out every file of the repository, also `.local` with the keys, designs and chats of this computer.
        fs: { allow: ['.', '../../node_modules', '../../packages'] },
        // By default a page of any other project on localhost may read what this server answers.
        cors: false,
        proxy: { '/trpc': api, '/auth': api, '/export': api },
    },
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    plugins: [tailwind(), tanstackStart({ spa: { enabled: true, prerender: { outputPath: '/index.html' } } }), react()],
});
