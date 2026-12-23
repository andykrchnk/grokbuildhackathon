import { createFileRoute } from '@tanstack/react-router';

import { Privacy } from '@/pages/privacy';
import { env } from '@/shared/config/env';

export const Route = createFileRoute('/privacy')({
    head: () => ({ meta: [{ title: 'Privacy · ' + env.VITE_APP_NAME }] }),
    component: Privacy,
});
