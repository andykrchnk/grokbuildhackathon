import inter from '@fontsource-variable/inter/files/inter-latin-standard-normal.woff2?url';
import montserrat from '@fontsource-variable/montserrat/files/montserrat-latin-wght-normal.woff2?url';
import { createRootRouteWithContext, HeadContent, Outlet, Scripts, Link } from '@tanstack/react-router';

import { Providers } from '@/app/providers';
import { env } from '@/shared/config/env';

import type { QueryClient } from '@tanstack/react-query';
import '@/app/styles/global.css';

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
    head: () => ({
        links: [inter, montserrat].map((href) => ({ rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' as const, href })),
        meta: [{ charSet: 'utf-8' }, { name: 'viewport', content: 'width=device-width, initial-scale=1' }, { title: env.VITE_APP_NAME }],
    }),
    component: Root,
    notFoundComponent: () => <Link to="/">Return to workspace</Link>,
});
function Root() {

    const { queryClient } = Route.useRouteContext();

    return (
        <html lang="en" className="dark" suppressHydrationWarning>
            <head>
                <HeadContent />
            </head>
            <body>
                <Providers client={queryClient}>
                    <Outlet />
                </Providers>
                <Scripts />
            </body>
        </html>
    );
}
