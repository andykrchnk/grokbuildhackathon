import { TRPCError } from '@trpc/server';

import { DesignFormatError, type DesignPreview } from '@repo/types';
import { $$agent, type AgentProvider } from '@repo/agent';
import { $$experiment, designInstructions, type DesignSandbox, type ExperimentStore } from '@repo/harness';

export function createSessions(store: ExperimentStore, provider: AgentProvider, sandbox?: DesignSandbox) {

    const agent = $$agent.create(provider);

    const active = new Map<string, { sessionId: string; controller: AbortController; draft?: { revision: number; model: DesignPreview } }>();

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

                if (event.type === 'agent.tool.started' && /^(write|edit|strreplace)$/i.test(event.tool)) sandbox?.prewarm?.(controller.signal);
                store.emit?.(event);
            }
        }

        function finish(success: boolean, preview = false, error?: unknown) {

            active.delete(experimentId);

            const base = { experimentId, sessionId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() };

            if (success) store.emit?.({ ...base, type: 'agent.completed', preview });
            else if (controller.signal.aborted) store.emit?.({ ...base, type: 'agent.cancelled' });
            else
                store.emit?.({
                    ...base,
                    type: 'agent.failed',
                    reason: error instanceof DesignFormatError ? error.message : 'Design session failed. Check provider configuration and workspace files.',
                });
        }

        const compile: DesignSandbox['compile'] | undefined =
            sandbox &&
            ((source) => {

                store.emit?.({ type: 'agent.building', experimentId, sessionId, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });

                return sandbox.compile(source, controller.signal);
            });

        function publish(model: DesignPreview) {

            const session = active.get(experimentId);

            if (session?.sessionId !== sessionId || controller.signal.aborted) return;

            const revision = (session.draft?.revision ?? 0) + 1;

            session.draft = { revision, model };
            store.emit?.({ type: 'agent.preview', experimentId, sessionId, revision, eventId: crypto.randomUUID(), timestamp: new Date().toISOString() });
        }

        void $$experiment.edit(target, run, controller.signal, compile, publish).then(
            (preview) => finish(true, preview),
            (error: unknown) => finish(false, false, error),
        );

        return { sessionId };
    }

    async function cancel(experimentId: string, sessionId: string) {

        const session = active.get(experimentId);

        if (session?.sessionId !== sessionId) throw new TRPCError({ code: 'NOT_FOUND', message: 'No matching active session' });
        session.controller.abort();
        await $$agent.cancel(agent, sessionId);
    }

    function preview(experimentId: string, sessionId: string, revision: number) {

        const session = active.get(experimentId);

        if (session?.sessionId !== sessionId || session.draft?.revision !== revision) return null;

        return session.draft.model;
    }

    return { sendMessage, cancel, preview };
}
