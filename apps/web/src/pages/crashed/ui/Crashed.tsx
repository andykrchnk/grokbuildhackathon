import { RotateCw } from 'lucide-react';

import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { Button } from '@/shared/ui/button';

/** What shows when a page breaks. The router has already written the error to the console. */
export function Crashed() {

    return (
        <main className="grid h-dvh place-items-center bg-background p-6 text-foreground">
            <div role="alert" className="flex max-w-sm flex-col gap-5">
                <div className="flex flex-col gap-1.5">
                    <h1 className={typeClass('title')} style={{ fontVariationSettings: fontWeights.semibold }}>
                        Something went wrong
                    </h1>
                    <p className="text-pretty text-muted-foreground">Reload the page to continue. Your projects are saved, and a run keeps going on the server.</p>
                </div>
                <div className="flex">
                    <Button leadingIcon={RotateCw} onClick={() => window.location.reload()}>
                        Reload
                    </Button>
                </div>
            </div>
        </main>
    );
}
