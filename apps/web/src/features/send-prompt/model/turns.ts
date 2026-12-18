import type { ChatMessageStatus } from '@repo/types';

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
};
