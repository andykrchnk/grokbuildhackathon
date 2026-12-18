import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';

import { useDesigns } from '@/entities/workspace';
import { NewProjectDialog } from '@/widgets/toolbar';

import { HomeScreen } from './HomeScreen';

/** The route's landing page: the stored designs, opened at /?design=<id>. */
export function HomePage() {

    const navigate = useNavigate({ from: '/' });

    const designs = useDesigns();

    const [creating, setCreating] = useState(false);

    const open = (designId: string) => void navigate({ search: { design: designId } });

    const status = designs.data ? 'ready' : designs.isError ? 'error' : 'loading';

    return (
        <>
            <HomeScreen designs={designs.data ?? []} status={status} onOpen={open} onCreate={() => setCreating(true)} onRetry={() => void designs.refetch()} />
            <NewProjectDialog open={creating} onOpenChange={setCreating} onCreated={(design) => open(design.id)} />
        </>
    );
}
