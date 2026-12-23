import { EventEmitter, on } from 'node:events';

import type { AgentProvider } from '@repo/agent';
import type { DesignSandbox, ExperimentStore } from '@repo/harness';
import type { ExperimentEvent } from '@repo/types';

import { createAssistant } from './assistant.ts';
import { createPlaces } from './places.ts';
import { createRoom } from './room.ts';
import { createSessions } from './sessions.ts';

import type { Connections } from './connections.ts';
import type { Snapshots } from './snapshots.ts';
import type { ServerContext } from './router.ts';

// The first send creates the experiment, so its browser cannot subscribe before dispatch.
// Keep a small handoff window per session. Durable history belongs to MongoDB.
const handoffLimit = 128;

/** `connections` finds the provider of each user; without it `provider` serves everybody. The workspace is the one of a server without sign-in. */
export function createContext(root: string, provider?: AgentProvider, sandbox?: DesignSandbox, connections?: Connections, snapshots?: Snapshots): ServerContext {

    const source = connections?.provider ?? provider;

    const relay = new EventEmitter<Record<string, [ExperimentEvent]>>();

    const recent = new Map<string, { sessionId: string; events: ExperimentEvent[] }>();

    function remember(event: ExperimentEvent) {

        if (!('sessionId' in event) || event.type === 'agent.motion') return;

        const { sessionId, experimentId } = event;

        let window = recent.get(experimentId);

        if (window?.sessionId !== sessionId) {

            window = { sessionId, events: [] };
            recent.set(experimentId, window);
        }

        // Only the newest model and review picture are of use to a late viewer.
        if (event.type === 'agent.preview' || event.type === 'agent.review') window.events = window.events.filter((item) => item.type !== event.type);
        window.events.push(event);

        if (window.events.length > handoffLimit) window.events.shift();

        if (event.type === 'agent.completed' || event.type === 'agent.failed' || event.type === 'agent.cancelled') {

            setTimeout(() => {

                if (recent.get(experimentId) === window) recent.delete(experimentId);
            }, 30000).unref();
        }
    }

    const store: ExperimentStore = {
        root,
        emit(event) {

            remember(event);
            relay.emit('experiment:' + event.experimentId, event);
        },
    };

    return {
        store,
        workspace: 'team',
        places: createPlaces(),
        room: createRoom({ store, snapshots }),
        connections,
        snapshots,
        sessions: source && createSessions(store, source, sandbox, { snapshots }),
        assistant: source && createAssistant(source),
        async *events(experimentId, signal, sessionId) {

            if (signal?.aborted) return;

            const live = on(relay, 'experiment:' + experimentId, { signal });

            try {

                const window = recent.get(experimentId);

                if (window && window.sessionId === sessionId) yield* [...window.events];

                for await (const [event] of live) {

                    if (!sessionId || !('sessionId' in event) || event.sessionId === sessionId) yield event;
                }
            } catch (error) {

                if (!signal?.aborted) throw error;
            } finally {

                await live.return?.();
            }
        },
    };
}
