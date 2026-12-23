import { DEMO_LIMITS, type Role } from '@repo/types';

/** Why somebody with this many projects cannot start another one, or undefined while they can. The team and a server without sign-in have no limit. */
export const whyNoNewProject = (role: Role | undefined, projects: number) =>
    role === 'member' && projects >= DEMO_LIMITS.projects ? 'Demo accounts hold one project at a time.' : undefined;
