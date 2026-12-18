import { createFileRoute } from '@tanstack/react-router';

import { IdentifierZod } from '@repo/types';
import { HomePage } from '@/pages/home';
import { Workspace } from '@/pages/workspace';

export const Route = createFileRoute('/')({
    validateSearch: (search): { design?: string; experiment?: string } => ({
        design: IdentifierZod.optional().catch(undefined).parse(search.design),
        experiment: IdentifierZod.optional().catch(undefined).parse(search.experiment),
    }),
    component: IndexPage,
});

function IndexPage() {

    const { design, experiment } = Route.useSearch();

    return design || experiment ? <Workspace /> : <HomePage />;
}
