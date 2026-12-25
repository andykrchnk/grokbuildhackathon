import { AgentError, type AgentProvider } from '@repo/agent';
import type { AgentModel, AgentProblem } from '@repo/types';

import { hideKey, sentence } from './connection-problems.ts';

export interface WatchOptions {
    /** What people call the provider. */
    name?: string;
    key?: string;
    /** Puts an error into other words for the person who reads it. */
    reword?(error: AgentError): AgentError;
    failed(error: AgentError, from: 'run' | 'ask'): void;
    worked(from: 'run' | 'ask'): void;
    /** Called when a run starts, which waits for it and does not start when it fails. What it returns is called when that run has ended, however it did. */
    hold?(): Promise<() => Promise<void>>;
}

/** The same provider, but somebody hears how its requests end, and its errors never carry the key. */
export function watchProvider(provider: AgentProvider, { name, key, reword, failed, worked, hold }: WatchOptions): AgentProvider {

    function report(error: unknown, from: 'run' | 'ask') {

        if (error instanceof AgentError) {

            failed(error, from);

            if (reword) return reword(error);
        }

        if (!key || !(error instanceof Error) || !error.message.includes(key)) return error;

        // The original is dropped with everything it carries.
        return error instanceof AgentError ? new AgentError(hideKey(error.message, key), error.code) : new Error(hideKey(error.message, key));
    }

    const { hostTools, ownProcess, models, quickModel } = provider;

    return {
        name,
        hostTools,
        ownProcess,
        models,
        quickModel,
        async *run(request, tools, options) {

            const release = await hold?.();

            try {

                yield* provider.run(request, tools, options);
            } catch (error) {

                throw report(error, 'run');
            } finally {

                await release?.();
            }

            worked('run');
        },
        // Whether it exists tells the app what the provider can do.
        ask:
            provider.ask &&
            (async (input) => {

                const answer = await provider.ask!(input).catch((error: unknown) => {

                    throw report(error, 'ask');
                });

                worked('ask');

                return answer;
            }),
        cancel: (sessionId) => provider.cancel(sessionId),
    };
}

/** Fails like the real provider would, with the reason why there is no real one. */
export function brokenProvider(reason: AgentProblem, models?: readonly AgentModel[], name?: string): AgentProvider {

    const fail = () => new AgentError(sentence(reason), reason.code);

    return {
        name,
        models,
        run: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(fail()) }) }),
        ask: () => Promise.reject(fail()),
        async cancel() {},
    };
}
