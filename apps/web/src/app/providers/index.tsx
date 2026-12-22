import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';

import { SignInGate } from '@/features/sign-in';
import { ThemeProvider } from '@/shared/components/theme';
import { FluidRoot } from '@/shared/components/fluid-root';
import { TooltipProvider } from '@/shared/ui/tooltip';

import type { ReactNode } from 'react';

export function Providers({ children, client }: { children: ReactNode; client: QueryClient }) {

    return (
        <QueryClientProvider client={client}>
            <ThemeProvider>
                <FluidRoot>
                    <TooltipProvider>
                        <SignInGate>{children}</SignInGate>
                    </TooltipProvider>
                </FluidRoot>
            </ThemeProvider>
        </QueryClientProvider>
    );
}
