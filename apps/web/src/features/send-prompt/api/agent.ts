import { z } from 'zod';

import { DesignPreviewZod, ExperimentEventZod, ExperimentZod, IdentifierZod, type ExperimentEvent, type ExperimentInput } from '@repo/types';
import type { AppRouter } from '@/shared/api/router';

export class ChatError extends Error {}

type Api = ReturnType<AppRouter['createCaller']>;

async function post(path: string, input: unknown) {

    const response = await fetch('/trpc/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15000),
    });

    if (response.status === 501)
        throw new ChatError(
            'The design agent is disabled. Install Grok Build CLI, set AGENT_PROVIDER=grok with GROK_BIN/GROK_LOGIN_HOME, restart the server, then authorize in the agent panel.',
        );

    if (response.status === 409) throw new ChatError('A request is already running. Please wait and try again.');

    if (!response.ok) throw new ChatError('Could not reach the design agent. Check the server and try again.');

    if (response.status === 204) return;

    return z.object({ result: z.object({ data: z.unknown().optional() }) }).parse(await response.json()).result.data;
}

export async function loadPreview(experimentId: string) {

    const response = await fetch('/trpc/experiment.preview?input=' + encodeURIComponent(JSON.stringify({ experimentId })), {
        cache: 'no-store',
        signal: AbortSignal.timeout(20000),
    });

    if (!response.ok) throw new ChatError('Could not load the new model.');

    return z.object({ result: z.object({ data: DesignPreviewZod }) }).parse(await response.json()).result.data;
}

export async function loadDraft(input: Parameters<Api['agent']['preview']>[0], signal: AbortSignal) {

    const response = await fetch('/trpc/agent.preview?input=' + encodeURIComponent(JSON.stringify(input)), {
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });

    if (!response.ok) throw new ChatError('Draft unavailable');

    return z.object({ result: z.object({ data: DesignPreviewZod.nullable() }) }).parse(await response.json()).result.data;
}

export async function createExperiment(requirements: string) {

    const input: ExperimentInput = {
        task: { requirements },
        environment: { gravity: { x: 0, y: -9.81, z: 0 }, objects: [] },
        objectives: [],
    };

    return ExperimentZod.parse(await post('experiment.create', input)).id;
}

type SendInput = Parameters<Api['agent']['sendMessage']>[0];
type Session = Parameters<Api['agent']['cancel']>[0];

export async function submitScreenshot(input: Parameters<Api['viewport']['submitScreenshot']>[0]) {

    await post('viewport.submitScreenshot', input);
}

export async function cancel(session: Session) {

    await post('agent.cancel', session);
}

export async function stream(input: SendInput, onStart: (session: Session) => void, onEvent: (event: ExperimentEvent) => void) {

    const { experimentId } = input;

    const source = new EventSource('/trpc/agent.events?input=' + encodeURIComponent(JSON.stringify({ experimentId })));

    const done = Promise.withResolvers<void>();

    const pending: ExperimentEvent[] = [];

    let sessionId: string | undefined;

    let closed = false;

    function receive(event: ExperimentEvent) {

        if (closed || event.experimentId !== experimentId || !('sessionId' in event)) return;

        // A fast provider can emit before the mutation response arrives.
        if (!sessionId) {

            pending.push(event);

            return;
        }

        if (event.sessionId !== sessionId) return;

        if (event.type === 'agent.started') {

            clearTimeout(deadline);
            deadline = setTimeout(disconnect, 390000);
        }

        onEvent(event);

        if (event.type === 'agent.completed' || event.type === 'agent.failed' || event.type === 'agent.cancelled') done.resolve();
    }

    function disconnect() {

        done.reject(new ChatError('Lost the live connection. Check the server and try again.'));
    }

    let deadline = setTimeout(disconnect, 15000);

    source.onerror = disconnect;
    source.addEventListener('serialized-error', disconnect);
    source.addEventListener('return', disconnect);
    source.onmessage = ({ data }) => {

        try {

            receive(ExperimentEventZod.parse(JSON.parse(data)));
        } catch {

            disconnect();
        }
    };

    source.addEventListener(
        'connected',
        async () => {

            clearTimeout(deadline);
            deadline = setTimeout(disconnect, 390000);

            try {

                const result = await post('agent.sendMessage', input);

                sessionId = z.object({ sessionId: IdentifierZod }).parse(result).sessionId;

                if (closed) return;
                onStart({ experimentId, sessionId });
                pending.forEach(receive);
            } catch (error) {

                done.reject(error);
            }
        },
        { once: true },
    );

    try {

        await done.promise;
    } finally {

        closed = true;
        clearTimeout(deadline);
        source.close();
    }
}
