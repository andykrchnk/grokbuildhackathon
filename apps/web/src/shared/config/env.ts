import { z } from 'zod';

// Zod otherwise probes for eval support, which the production security policy reports.
z.config({ jitless: true });

export const env = z
    .object({
        VITE_APP_NAME: z.string().trim().min(1).default('TendonAI'),
        /** Public address of the site. Link previews need full addresses, and the page is built once for everyone. */
        VITE_SITE_URL: z.url().default('https://tendon.oryks.org'),
    })
    .parse(import.meta.env);
