import { TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import { Hono } from 'hono';

import { appRouter, type ServerContext } from './router.ts';

import type { Identity } from './access.ts';

export { appRouter, type AppRouter, type ServerContext } from './router.ts';

/** `identify` says who sent a request and whose designs they may reach. Without it nobody signs in and everything is the team's. */
export function createApp(context: ServerContext, identify?: (request: Request) => Identity | undefined) {

    const app = new Hono();

    app.get('/health', (c) => c.json({ status: 'ok' }));
    app.all('/trpc/*', (c) =>
        fetchRequestHandler({
            endpoint: '/trpc',
            req: c.req.raw,
            router: appRouter,
            createContext: ({ req }) => {

                if (!identify) return context;

                const identity = identify(req);

                // The session can end after the route was checked, and nobody is not the team.
                if (!identity) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Not signed in' });

                context.places.countRequest(identity.workspace);

                return { ...context, user: identity.user, workspace: identity.workspace };
            },
            allowBatching: false,
            // The answer only says that something failed, so the reason has to be in the log.
            onError: ({ error, path, req }) => {

                if (error.code === 'INTERNAL_SERVER_ERROR' && !req.signal.aborted) console.error('Could not answer ' + path, (error.cause ?? error).message.slice(0, 500));
            },
        }),
    );

    return app;
}

export { createContext } from './context.ts';
