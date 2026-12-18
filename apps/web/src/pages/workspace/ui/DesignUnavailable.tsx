import { useNavigate } from '@tanstack/react-router';
import { ArrowLeft, RotateCw } from 'lucide-react';

import { DesignError } from '@/entities/workspace';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { Button } from '@/shared/ui/button';

/** A deep link to a design that is missing, or that could not be loaded. */
export function DesignUnavailable({ error, onRetry }: { error: Error; onRetry: () => void }) {

    const navigate = useNavigate({ from: '/' });

    const missing = error instanceof DesignError && error.kind === 'not-found';

    return (
        <main className="grid h-dvh place-items-center bg-background p-6">
            <div role="alert" className="flex max-w-sm flex-col gap-5">
                <div className="flex flex-col gap-1.5">
                    <h1 className={typeClass('title')} style={{ fontVariationSettings: fontWeights.semibold }}>
                        {missing ? 'Project not found' : 'Project unavailable'}
                    </h1>
                    <p className="text-pretty text-muted-foreground">{missing ? 'This link points to a project that does not exist or was removed.' : error.message}</p>
                </div>
                <div className="flex gap-2">
                    <Button variant={missing ? 'primary' : 'secondary'} leadingIcon={ArrowLeft} onClick={() => void navigate({ search: {} })}>
                        Back to projects
                    </Button>
                    {!missing && (
                        <Button variant="primary" leadingIcon={RotateCw} onClick={onRetry}>
                            Try again
                        </Button>
                    )}
                </div>
            </div>
        </main>
    );
}
