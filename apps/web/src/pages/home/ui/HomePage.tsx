import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';

import { useCreateDesign, useDesigns, whyNoNewProject } from '@/entities/workspace';
import { useAccount } from '@/features/sign-in';
import { ManageProjectDialogs, type ProjectAction } from '@/widgets/toolbar';

import { HomeScreen, type HomeScreenHandle } from './HomeScreen';

/** The route's landing page: the stored designs, opened at /?design=<id>. */
export function HomePage() {

    const navigate = useNavigate({ from: '/' });

    const designs = useDesigns();

    const create = useCreateDesign();

    const account = useAccount();

    const [action, setAction] = useState<ProjectAction | null>(null);

    const screen = useRef<HomeScreenHandle>(null);

    const open = (designId: string) => void navigate({ search: { design: designId } });

    const status = designs.data ? 'ready' : designs.isError ? 'error' : 'loading';

    const full = whyNoNewProject(account?.role, designs.data?.length ?? 0);

    function start() {

        if (!create.isPending && !full) create.mutate(undefined, { onSuccess: (design) => open(design.id) });
    }

    return (
        <>
            <HomeScreen
                ref={screen}
                designs={designs.data ?? []}
                status={status}
                personal={account?.role !== 'admin'}
                onOpen={open}
                onCreate={start}
                creating={create.isPending}
                full={full}
                createError={create.error?.message}
                onRename={(design) => setAction({ kind: 'rename', design })}
                onDelete={(design) => setAction({ kind: 'delete', design })}
                onRetry={() => void designs.refetch()}
            />
            <ManageProjectDialogs action={action} onClose={() => setAction(null)} focusAfterDelete={() => screen.current?.focusTarget() ?? null} />
        </>
    );
}
