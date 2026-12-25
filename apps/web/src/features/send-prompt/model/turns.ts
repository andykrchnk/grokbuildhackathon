import type { ActivityEntry, Addition, ChatMessageStatus, Suggestion, TeamMember } from '@repo/types';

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

/** What the user wrote to a run that was already working. */
export type TurnAddition = Addition & {
    /** The server has not confirmed it yet. */
    sending?: boolean;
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
    /** What the user added while the reply was written; it stands where the agent read it. */
    additions?: readonly TurnAddition[];
    /** Why the run failed, or where the latest version of a stopped run is. */
    reason?: string;
    /** The run did not finish, but its latest version that builds was saved. */
    kept?: boolean;
    suggestions?: readonly Suggestion[];
    startedAt?: string;
    finishedAt?: string;
};
