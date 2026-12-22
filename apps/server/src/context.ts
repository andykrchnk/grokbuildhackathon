import { EventEmitter, on } from 'node:events';

import type { AgentProvider } from '@repo/agent';
import type { DesignSandbox, ExperimentStore } from '@repo/harness';
import type { ExperimentEvent } from '@repo/types';

import { createAssistant } from './assistant.ts';
import { createSessions } from './sessions.ts';

import type { AgentAuth } from './agent-auth.ts';
import type { ServerContext } from './router.ts';

// The relay belongs to one server instance. It retains no event history.
export function createContext(root: string, provider?: AgentProvider, sandbox?: DesignSandbox, auth?: AgentAuth): ServerContext {

    const relay = new EventEmitter<Record<string, [ExperimentEvent]>>();

    const store: ExperimentStore = {
        root,
        emit(event) {

            relay.emit('experiment:' + event.experimentId, event);
        },
    };

    return {
        store,
        auth,
        sessions: provider && createSessions(store, provider, sandbox),
        assistant: provider && createAssistant(provider),
        async *events(experimentId, signal) {

            try {

                for await (const [event] of on(relay, 'experiment:' + experimentId, { signal })) {

                    yield event;
                }
            } catch (error) {

                if (!signal?.aborted) throw error;
            }
        },
    };
}
