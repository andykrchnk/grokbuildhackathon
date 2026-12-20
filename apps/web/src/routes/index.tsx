import { createFileRoute } from '@tanstack/react-router';

import { IdentifierZod } from '@repo/types';
import { HomePage } from '@/pages/home';
import { Workspace } from '@/pages/workspace';

export const Route = createFileRoute('/')({
    validateSearch: (search): { design?: string; experiment?: string; trial?: string; openTrial?: boolean } => ({
        design: IdentifierZod.optional().catch(undefined).parse(search.design),
        trial: IdentifierZod.optional().catch(undefined).parse(search.trial),
        openTrial: search.openTrial === true || undefined,
        experiment: IdentifierZod.optional().catch(undefined).parse(search.experiment),
    }),
    component: IndexPage,
});

function IndexPage() {

    const { design, experiment, trial, openTrial } = Route.useSearch();

    return design || experiment || trial || openTrial ? <Workspace /> : <HomePage />;
}
