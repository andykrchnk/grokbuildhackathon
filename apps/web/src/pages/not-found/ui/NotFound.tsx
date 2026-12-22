import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';

import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { Button } from '@/shared/ui/button';

/** An address that belongs to no page of the app. */
export function NotFound() {

    const navigate = useNavigate();

    return (
        <main className="grid h-dvh place-items-center bg-background p-6">
            <div className="flex max-w-sm flex-col gap-5">
                <div className="flex flex-col gap-1.5">
                    <h1 className={typeClass('title')} style={{ fontVariationSettings: fontWeights.semibold }}>
                        Page not found
                    </h1>
                    <p className="text-pretty text-muted-foreground">There is nothing at this address.</p>
                </div>
                <div className="flex">
                    <Button leadingIcon={ArrowLeft} onClick={() => void navigate({ to: '/' })}>
                        Back to projects
                    </Button>
                </div>
            </div>
        </main>
    );
}
