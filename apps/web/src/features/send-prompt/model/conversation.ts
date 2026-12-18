import { useMutation } from '@tanstack/react-query';
import { create } from 'zustand';

import { driveExperiment, driveSummary } from '@/entities/assembly';

import { ChatError, cancel, createExperiment, stream } from '../api/agent.ts';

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

async function sendPrompt({ text, preview }: { text: string; preview: string }) {

    const state = useConversation.getState();

    if (!text || state.busy) return;

    const messages: Message[] = [...state.messages, { role: 'user', text }];

    update({ messages, busy: true, status: 'Connecting…' });

    let reply = '';

    let afterTool = false;

    try {

        const experimentId = state.experimentId ?? (await createExperiment(driveExperiment));

        update({ experimentId });

        const history = state.messages
            .slice(-10)
            .map(({ role, text }) => role + ': ' + text)
            .join('\n')
            .slice(-12000);

        const message =
            'Static viewport preview (separate from editable files): ' + driveSummary + ' ' + preview + '\nRecent conversation:\n' + history + '\nCurrent user request: ' + text;

        await stream(
            { experimentId, message },
            (session) => update({ session, status: 'Reviewing assembly…' }),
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
                    case 'agent.completed':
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
    } catch (error) {

        update({ status: error instanceof ChatError ? error.message : 'Could not connect to the design agent. Check the server and try again.' });
    } finally {

        update({ busy: false, session: undefined });
    }
}

export function useSendPrompt() {

    return useMutation({ mutationFn: sendPrompt, retry: false, networkMode: 'always' }).mutate;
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
