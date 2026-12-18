import { z } from 'zod';

export const env = z.object({ VITE_APP_NAME: z.string().trim().min(1).default('TendonAI') }).parse(import.meta.env);
