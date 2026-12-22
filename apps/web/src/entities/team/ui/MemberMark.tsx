import { Cog, Compass, Gauge, PencilRuler, SearchCheck, UserRound, type LucideIcon } from 'lucide-react';

import type { TeamRole } from '@repo/types';
import { cn } from '@/shared/lib/utils';

import { memberColor, memberInk, type Identity } from '../model/identity';

const icons: Record<TeamRole, LucideIcon> = { lead: Compass, modeler: PencilRuler, mechanism: Cog, tester: Gauge, reviewer: SearchCheck };

export const roleIcon = (role: TeamRole | undefined) => (role ? icons[role] : UserRound);

/** A member's sign: its color says which one, the icon what it does. The name always stands next to it. */
export function MemberMark({ member, size = 20, className }: { member: Identity; size?: 16 | 20; className?: string }) {

    const Icon = roleIcon(member.role);

    return (
        <span
            aria-hidden
            className={cn('grid shrink-0 place-items-center', size === 20 ? 'size-5 rounded-md' : 'size-4 rounded-[5px]', className)}
            style={{ backgroundColor: memberColor(member.position), color: memberInk }}
        >
            <Icon size={size === 20 ? 13 : 11} strokeWidth={2} />
        </span>
    );
}
