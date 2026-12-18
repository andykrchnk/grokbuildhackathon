import { createFileRoute } from '@tanstack/react-router';

import { IdentifierZod } from '@repo/types';
import { HomePage } from '@/pages/home';
import { Workspace } from '@/pages/workspace';

export const Route = createFileRoute('/')({
    validateSearch: (search): { design?: string } => ({ design: IdentifierZod.optional().catch(undefined).parse(search.design) }),
    component: IndexPage,
});

function IndexPage() {

    const { design } = Route.useSearch();

    return design ? <Workspace /> : <HomePage />;
}
