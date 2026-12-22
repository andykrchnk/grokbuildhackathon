import type { ActivityEntry, ChatMessageStatus, Suggestion, TeamMember } from '@repo/types';

import type { DesignResult } from './results.ts';

export type ToolStep = {
    callId: string;
    tool: string;
    status: 'active' | 'complete' | 'error';
    arguments?: string;
    result?: string;
    files?: string[];
    command?: string;
};

export type ChatTurn = {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    tools: ToolStep[];
    result?: DesignResult;
    /** Stored status of the message; absent on a turn that only exists locally. */
    status?: ChatMessageStatus;
    /** Everything the run did, in order; absent on replies from before the log existed. */
    activity?: readonly ActivityEntry[];
    /** The agents that built it together, lead first; absent when one agent worked alone. */
    team?: readonly TeamMember[];
    /** Why the run failed. */
    reason?: string;
    /** The run did not finish, but its latest version that builds was saved. */
    kept?: boolean;
    suggestions?: readonly Suggestion[];
    startedAt?: string;
    finishedAt?: string;
};
