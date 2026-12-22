import { BrandMark } from '@/shared/components/brand-mark';
import { env } from '@/shared/config/env';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';

/** Shows while nobody can say whether the user is signed in. The check behind it keeps running. */
export function Unreachable() {

    return (
        <main className="grid min-h-dvh place-items-center bg-background px-6 text-foreground">
            <div role="status" className="flex w-full max-w-80 flex-col gap-3">
                <BrandMark size={24} className="text-foreground" label={env.VITE_APP_NAME} />
                <h1 className={typeClass('title')} style={{ fontVariationSettings: `'wght' ${fontWeights.semibold}` }}>
                    Can’t reach the server
                </h1>
                <p className={cn(typeClass('body'), 'text-pretty text-muted-foreground')}>Check your connection. This page keeps trying and opens as soon as the server answers.</p>
            </div>
        </main>
    );
}
