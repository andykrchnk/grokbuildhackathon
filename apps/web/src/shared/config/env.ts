import { z } from 'zod';

export const env = z.object({ VITE_APP_NAME: z.string().trim().min(1).default('Axial') }).parse(import.meta.env);
