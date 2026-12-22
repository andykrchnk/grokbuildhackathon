import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { Hono } from 'hono';

import { appRouter, type ServerContext } from './router.ts';

export { appRouter, type AppRouter, type ServerContext } from './router.ts';

/** `identify` names who sent a request. */
export function createApp(context: ServerContext, identify?: (request: Request) => string | undefined) {

    const app = new Hono();

    app.get('/health', (c) => c.json({ status: 'ok' }));
    app.all('/trpc/*', (c) =>
        fetchRequestHandler({ endpoint: '/trpc', req: c.req.raw, router: appRouter, createContext: ({ req }) => ({ ...context, user: identify?.(req) }), allowBatching: false }),
    );

    return app;
}

export { createContext } from './context.ts';
