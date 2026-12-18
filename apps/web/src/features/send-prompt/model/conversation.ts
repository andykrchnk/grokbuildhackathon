import { useEffect } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { create } from 'zustand';

import { useAssembly } from '@/entities/assembly';

import { ChatError, loadDraft, loadPreview, cancel, createExperiment, stream } from '../api/agent.ts';

type Message = { role: 'user' | 'agent'; text: string };
type Session = Parameters<typeof cancel>[0];
interface Conversation {
    messages: Message[];
    experimentId?: string;
    busy: boolean;
    status: string;
    session?: Session;
}

export const useConversation = create<Conversation>(() => ({ messages: [], busy: false, status: '' }));

const update = useConversation.setState;

async function sendPrompt(text: string) {

    const state = useConversation.getState();

    if (!text || state.busy) return;

    const messages: Message[] = [...state.messages, { role: 'user', text }];

    update({ messages, busy: true, status: 'Connecting…' });

    let reply = '';

    let afterTool = false;

    let built = false;

    let pending: AbortController | undefined;

    let showingDraft = false;

    const saved = useAssembly.getState().model;

    try {

        const experimentId = state.experimentId ?? (await createExperiment(text));

        update({ experimentId });

        const history = state.messages
            .slice(-10)
            .map(({ role, text }) => role + ': ' + text)
            .join('\n')
            .slice(-12000);

        const viewport = saved ? 'Current CAD model: ' + saved.assembly.name + '. Read the two files for its geometry.' : '';

        const message = [viewport, history && 'Recent conversation:\n' + history, saved || history ? 'Current user request: ' + text : text].filter(Boolean).join('\n');

        await stream(
            { experimentId, message },
            (session) => update({ session, status: saved ? 'Reviewing assembly…' : 'Reading request…' }),
            (event) => {

                switch (event.type) {
                    case 'agent.message':
                        if (!event.message) break;

                        if (afterTool && reply.trim()) reply = reply.trimEnd() + '\n\n';
                        afterTool = false;
                        reply += event.message;
                        update({ messages: [...messages, { role: 'agent', text: reply }], status: '' });
                        break;
                    case 'agent.tool.started':
                        afterTool = true;
                        update({ status: event.tool === 'read_file' ? 'Reading design…' : 'Working on design…' });
                        break;
                    case 'agent.building':
                        update({ status: 'Building 3D model…' });
                        break;
                    case 'agent.preview': {

                        pending?.abort();

                        const request = new AbortController();

                        pending = request;

                        const { sessionId, revision } = event;

                        void loadDraft({ experimentId, sessionId, revision }, request.signal)
                            .then((draft) => {

                                if (!draft || request.signal.aborted) return;
                                showingDraft = true;

                                useAssembly.getState().display(draft);

                                if (useConversation.getState().status === 'Building 3D model…') update({ status: 'Preview updated. Still designing…' });
                            })
                            .catch(() => {

                                if (!request.signal.aborted) update({ status: 'Waiting for the next preview…' });
                            });
                        break;
                    }

                    case 'agent.completed':
                        if (event.preview) {

                            built = true;
                            update({ session: undefined, status: 'Loading model…' });
                            break;
                        }

                        update({ status: reply.trim() ? '' : 'Request complete.' });
                        break;
                    case 'agent.failed':
                        update({ status: event.reason });
                        break;
                    case 'agent.cancelled':
                        update({ status: 'Stopped.' });
                        break;
                }
            },
        );

        pending?.abort();

        if (built) {

            const preview = await loadPreview(experimentId);

            useAssembly.getState().display(preview);
            showingDraft = false;
            update({ status: reply.trim() ? '' : 'Model ready.' });

            return experimentId;
        }
    } catch (error) {

        update({ status: error instanceof ChatError ? error.message : 'Could not connect to the design agent. Check the server and try again.' });
    } finally {

        pending?.abort();

        // Drafts belong only to this turn. Cancellation or failure leaves the saved design intact.
        if (showingDraft && !built) useAssembly.getState().display(saved);
        update({ busy: false, session: undefined });
    }
}

export function useSendPrompt() {

    const navigate = useNavigate({ from: '/' });

    return useMutation({
        mutationFn: sendPrompt,
        retry: false,
        networkMode: 'always',
        onSuccess: (experiment) => {

            if (experiment) void navigate({ search: { experiment }, replace: true });
        },
    }).mutate;
}

export async function stopPrompt() {

    const { session } = useConversation.getState();

    if (!session) return;

    const experimentId = session.experimentId;

    update({ session: undefined, status: 'Stopping…' });

    try {

        await cancel(session);
    } catch {

        if (useConversation.getState().experimentId === experimentId && useConversation.getState().status === 'Stopping…')
            update({ session, status: 'Could not stop the request. Try again.' });
    }
}

export function useRestorePreview() {

    const { experiment } = useSearch({ from: '/' });

    const active = useConversation((state) => state.experimentId);

    const restore = Boolean(experiment && experiment !== active);

    const { data, isError } = useQuery({
        queryKey: ['preview', experiment],
        queryFn: () => loadPreview(experiment ?? ''),
        enabled: restore,
        retry: false,
    });

    useEffect(() => {

        if (!restore) return;

        if (data) {

            useAssembly.getState().display(data);
            update({ experimentId: experiment, status: '', messages: [], busy: false });
        } else if (isError) {

            update({ status: 'This model is unavailable. Check the server and reload.', busy: false });
        } else update({ status: 'Loading model…', busy: true });
    }, [data, isError, experiment, restore]);
}
