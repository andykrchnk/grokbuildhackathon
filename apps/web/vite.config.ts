import { fileURLToPath } from 'node:url';

import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
    server: { proxy: { '/trpc': process.env.TENDON_API_ORIGIN ?? 'http://127.0.0.1:3001' } },
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    plugins: [tailwind(), tanstackStart({ spa: { enabled: true, prerender: { outputPath: '/index.html' } } }), react()],
});
