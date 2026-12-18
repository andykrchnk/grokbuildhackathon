import { TRPCError } from '@trpc/server';

import { DesignFormatError } from '@repo/types';
import { $$agent, type AgentProvider } from '@repo/agent';
import { $$experiment, designInstructions, type ExperimentStore } from '@repo/harness';

export function createSessions(store: ExperimentStore, provider: AgentProvider) {

    const agent = $$agent.create(provider);

    const active = new Map<string, { sessionId: string; controller: AbortController }>();

    async function sendMessage(experimentId: string, message: string) {

        const target = { ...store, experimentId };

        const { task } = await $$experiment.get(target);

        const previousIterations = await $$experiment.getIterations(target);

        if (active.has(experimentId)) throw new TRPCError({ code: 'CONFLICT', message: 'Experiment already has an active session' });

        const sessionId = crypto.randomUUID();

        const controller = new AbortController();

        active.set(experimentId, { sessionId, controller });

        async function run(workspace: string) {

            const events = $$agent.run(agent, {
                experimentId,
                sessionId,
                workspace,
                task,
                message,
                previousIterations,
                instructions: designInstructions,
                commands: ['engine history --json'],
            });

            for await (const event of events) {

                controller.signal.throwIfAborted();
                store.emit?.(event);
            }
        }

        function finish(success: boolean, error?: unknown) {

            active.delete(experimentId);

            const base = { experimentId, sessionId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() };

            if (success) store.emit?.({ ...base, type: 'agent.completed' });
            else if (controller.signal.aborted) store.emit?.({ ...base, type: 'agent.cancelled' });
            else
                store.emit?.({
                    ...base,
                    type: 'agent.failed',
                    reason: error instanceof DesignFormatError ? error.message : 'Design session failed. Check provider configuration and workspace files.',
                });
        }

        void $$experiment.edit(target, run, controller.signal).then(
            () => finish(true),
            (error: unknown) => finish(false, error),
        );

        return { sessionId };
    }

    async function cancel(experimentId: string, sessionId: string) {

        const session = active.get(experimentId);

        if (session?.sessionId !== sessionId) throw new TRPCError({ code: 'NOT_FOUND', message: 'No matching active session' });
        session.controller.abort();
        await $$agent.cancel(agent, sessionId);
    }

    return { sendMessage, cancel };
}
