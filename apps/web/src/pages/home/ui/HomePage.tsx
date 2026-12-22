import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';

import { useDesigns } from '@/entities/workspace';
import { ManageProjectDialogs, NewProjectDialog, type ProjectAction } from '@/widgets/toolbar';

import { HomeScreen, type HomeScreenHandle } from './HomeScreen';

/** The route's landing page: the stored designs, opened at /?design=<id>. */
export function HomePage() {

    const navigate = useNavigate({ from: '/' });

    const designs = useDesigns();

    const [creating, setCreating] = useState(false);

    const [action, setAction] = useState<ProjectAction | null>(null);

    const screen = useRef<HomeScreenHandle>(null);

    const open = (designId: string) => void navigate({ search: { design: designId } });

    const status = designs.data ? 'ready' : designs.isError ? 'error' : 'loading';

    return (
        <>
            <HomeScreen
                ref={screen}
                designs={designs.data ?? []}
                status={status}
                onOpen={open}
                onCreate={() => setCreating(true)}
                onRename={(design) => setAction({ kind: 'rename', design })}
                onDelete={(design) => setAction({ kind: 'delete', design })}
                onRetry={() => void designs.refetch()}
            />
            <NewProjectDialog open={creating} onOpenChange={setCreating} onCreated={(design) => open(design.id)} />
            <ManageProjectDialogs action={action} onClose={() => setAction(null)} focusAfterDelete={() => screen.current?.focusTarget() ?? null} />
        </>
    );
}
