import { createFileRoute } from '@tanstack/react-router';

import { IdentifierZod } from '@repo/types';
import { SignedIn } from '@/app/providers/SignedIn';
import { HomePage } from '@/pages/home';
import { Workspace } from '@/pages/workspace';
import { canonical } from '@/shared/config/share';

export const Route = createFileRoute('/')({
    validateSearch: (search): { design?: string; experiment?: string } => ({
        design: IdentifierZod.optional().catch(undefined).parse(search.design),
        experiment: IdentifierZod.optional().catch(undefined).parse(search.experiment),
    }),
    component: IndexPage,
});

function IndexPage() {

    const { design, experiment } = Route.useSearch();

    return (
        <>
            <link rel="canonical" href={canonical('/')} />
            <SignedIn>{design || experiment ? <Workspace /> : <HomePage />}</SignedIn>
        </>
    );
}
