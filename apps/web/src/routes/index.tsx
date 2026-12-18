import { createFileRoute } from '@tanstack/react-router';

import { IdentifierZod } from '@repo/types';
import { Workspace } from '@/pages/workspace';

export const Route = createFileRoute('/')({
    validateSearch: (search): { experiment?: string } => ({ experiment: IdentifierZod.optional().catch(undefined).parse(search.experiment) }),
    component: Workspace,
});
