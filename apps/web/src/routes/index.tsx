import { createFileRoute } from '@tanstack/react-router';

import { Workspace } from '@/pages/workspace';

export const Route = createFileRoute('/')({ component: Workspace });
