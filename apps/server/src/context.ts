import { EventEmitter, on } from 'node:events';

import type { ExperimentEvent } from '@repo/types';

import type { ServerContext } from './router.ts';

// The relay belongs to one server instance. It retains no event history.
export function createContext(root: string): ServerContext {

    const relay = new EventEmitter<Record<string, [ExperimentEvent]>>();

    return {
        store: {
            root,
            emit(event) {

                relay.emit('experiment:' + event.experimentId, event);
            },
        },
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
