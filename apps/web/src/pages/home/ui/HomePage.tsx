import { useNavigate } from '@tanstack/react-router';

import { useDesigns, useCreateDesign } from '@/entities/workspace';

import { HomeScreen } from './HomeScreen';

/** The route's landing page: the stored designs, opened at /?design=<id>. */
export function HomePage() {

    const navigate = useNavigate({ from: '/' });

    const designs = useDesigns();

    const create = useCreateDesign();

    const open = (designId: string) => void navigate({ search: { design: designId } });

    const status = designs.data ? 'ready' : designs.isError ? 'error' : 'loading';

    function start() {

        if (!create.isPending) create.mutate(undefined, { onSuccess: (design) => open(design.id) });
    }

    return (
        <HomeScreen
            designs={designs.data ?? []}
            status={status}
            onOpen={open}
            onCreate={start}
            creating={create.isPending}
            createError={create.error?.message}
            onRetry={() => void designs.refetch()}
        />
    );
}
