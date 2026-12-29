import { ClientOnly, createRootRouteWithContext, HeadContent, Outlet, Scripts } from '@tanstack/react-router';

import { Providers } from '@/app/providers';
import { NotFound } from '@/pages/not-found';
import { env } from '@/shared/config/env';
import { shareMeta } from '@/shared/config/share';

import type { QueryClient } from '@tanstack/react-query';
import '@/app/styles/global.css';

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
    head: () => ({
        links: [
            { rel: 'icon', sizes: '48x48', href: '/favicon.ico' },
            { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
            { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
            { rel: 'manifest', href: '/site.webmanifest' },
            { rel: 'preload', as: 'font', type: 'font/woff2', crossOrigin: 'anonymous', href: '/fonts/mona-sans-latin.woff2' },
            { rel: 'describedby', type: 'text/plain', href: '/llms.txt' },
        ],
        meta: [
            { charSet: 'utf-8' },
            { name: 'viewport', content: 'width=device-width, initial-scale=1' },
            { name: 'theme-color', content: '#0b0c0e' },
            { title: env.VITE_APP_NAME },
            ...shareMeta,
        ],
    }),
    component: Root,
    notFoundComponent: NotFound,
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
                    {/* The built page is one empty shell for every address, so what React finds there has to be empty as well. */}
                    <ClientOnly>
                        <Outlet />
                    </ClientOnly>
                </Providers>
                <Scripts />
            </body>
        </html>
    );
}
