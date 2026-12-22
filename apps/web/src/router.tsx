import { QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';

import { Crashed } from '@/pages/crashed';

import { routeTree } from './routeTree.gen';

export function getRouter() {

    return createRouter({ routeTree, context: { queryClient: new QueryClient() }, defaultErrorComponent: Crashed });
}

declare module '@tanstack/react-router' {
    interface Register {
        router: ReturnType<typeof getRouter>;
    }
}
