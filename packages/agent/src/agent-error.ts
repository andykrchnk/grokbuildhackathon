import type { AgentProblemCode } from '@repo/types';

/** A failure whose message is written for the user. The code tells the app which help to offer. */
export class AgentError extends Error {
    readonly code?: AgentProblemCode;

    constructor(message: string, code?: AgentProblemCode, options?: ErrorOptions) {

        super(message, options);
        this.name = 'AgentError';
        this.code = code;
    }
}
