import { useEffect } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { create } from 'zustand';

import { playback, revisionPreview } from '@/entities/simulation';
import { useAssembly, renderReview } from '@/entities/assembly';

import { ChatError, submitScreenshot, loadDraft, loadPreview, cancel, createExperiment, stream } from '../api/agent.ts';

import { sketchQueue } from './sketches.ts';
import { noteEngineering, type DesignResult } from './results.ts';

export type { DesignResult } from './results.ts';
export { openDesignResult } from './results.ts';

export type ToolStep = {
    callId: string;
    tool: string;
    status: 'active' | 'complete' | 'error';
    arguments?: string;
    result?: string;
    files?: string[];
    command?: string;
};

export type ChatTurn = { id: string; role: 'user' | 'assistant'; text: string; tools: ToolStep[]; result?: DesignResult };

type Session = Parameters<typeof cancel>[0];

type Phase = 'idle' | 'submitted' | 'streaming' | 'error';

interface Conversation {
    turns: ChatTurn[];
    experimentId?: string;
    phase: Phase;
    notice: string;
    session?: Session;
}

export const useConversation = create<Conversation>(() => ({ turns: [], phase: 'idle', notice: '' }));

const update = useConversation.setState;

function busy(phase: Phase) {

    return phase === 'submitted' || phase === 'streaming';
}

function withAssistant(turns: ChatTurn[], patch: (turn: ChatTurn) => ChatTurn) {

    const next = [...turns];

    for (let index = next.length - 1; index >= 0; index -= 1) {

        const turn = next[index];

        if (turn?.role !== 'assistant') continue;
        next[index] = patch(turn);

        return next;
    }

    return next;
}

async function sendPrompt({ text }: { text: string }) {

    const state = useConversation.getState();

    if (!text || busy(state.phase)) return;

    const turns: ChatTurn[] = [...state.turns, { id: crypto.randomUUID(), role: 'user', text, tools: [] }, { id: crypto.randomUUID(), role: 'assistant', text: '', tools: [] }];

    update({ turns, phase: 'submitted', notice: '' });

    let reply = '';

    let afterTool = false;

    let built = false;

    let reviewing = false;

    let pending: AbortController | undefined;

    let showingDraft = false;

    let displayedRevision: number | undefined;

    const saved = useAssembly.getState().latest;

    if (saved !== useAssembly.getState().model) useAssembly.getState().display(saved);

    const sketches = sketchQueue((part) => {

        showingDraft = true;
        useAssembly.getState().sketch(part);
        update({ notice: 'Sketching ' + part.name + '…' });
    });

    const assessments = new Map<string, string>();

    try {

        const experimentId = state.experimentId ?? (await createExperiment(text));

        update({ experimentId });

        const history = state.turns
            .slice(-10)
            .map((turn) => turn.role + ': ' + turn.text)
            .join('\n')
            .slice(-12000);

        const viewport = saved ? 'Current CAD model: ' + saved.assembly.name + '. Read the two files for its geometry.' : '';

        const message = [viewport, history && 'Recent conversation:\n' + history, saved || history ? 'Current user request: ' + text : text].filter(Boolean).join('\n');

        await stream(
            { experimentId, message, live: true, visualReview: true, autoEvaluate: true },
            (session) => update({ session, notice: saved ? 'Reviewing assembly…' : 'Reading request…' }),
            (event) => {

                const result = noteEngineering(event, useConversation.getState().turns.at(-1)?.result);

                if (result) update({ turns: withAssistant(useConversation.getState().turns, (turn) => ({ ...turn, result })) });

                switch (event.type) {
                    case 'agent.sketch':
                        if (!saved && displayedRevision === undefined) sketches.add(event.part);
                        break;
                    case 'agent.motion':
                        if (event.revision === displayedRevision) {

                            playback.live({ time: event.time, transforms: event.transforms });

                            if (event.time < 0.2) update({ notice: 'Simulating…' });
                        }

                        break;
                    case 'agent.progress': {

                        update({ notice: event.message });

                        if (/^(Frozen checks|Unverified|Attempt limit|Test planning)/.test(event.message)) {

                            reply += (reply ? '\n\n' : '') + event.message + '\n\n';
                            update({ turns: withAssistant(useConversation.getState().turns, (turn) => ({ ...turn, text: reply })) });
                        }

                        if (event.iteration) {

                            playback.live(null);
                            displayedRevision = undefined;

                            const { id } = event.iteration;

                            assessments.set(id, event.message);
                            reply += (reply ? '\n\n' : '') + '**' + event.message + '**\n\n';
                            update({ turns: withAssistant(useConversation.getState().turns, (turn) => ({ ...turn, text: reply })) });
                            pending?.abort();

                            const request = new AbortController();

                            pending = request;
                            void revisionPreview(experimentId, id)
                                .then((model) => {

                                    if (request.signal.aborted) return;
                                    showingDraft = true;
                                    useAssembly.getState().display(model);
                                })
                                .catch(() => {

                                    if (!request.signal.aborted) update({ notice: 'Could not open iteration.' });
                                });
                        }

                        break;
                    }

                    case 'agent.message':
                        if (!event.message) break;

                        if (afterTool && reply.trim()) reply = reply.trimEnd() + '\n\n';
                        afterTool = false;
                        reply += event.message;
                        update({
                            phase: 'streaming',
                            notice: '',
                            turns: withAssistant(useConversation.getState().turns, (turn) => ({ ...turn, text: reply })),
                        });
                        break;
                    case 'agent.tool.started':
                        afterTool = true;
                        update({
                            phase: 'streaming',
                            notice: event.tool === 'read_file' || event.tool === 'Read' ? 'Reading design…' : 'Working on design…',
                            turns: withAssistant(useConversation.getState().turns, (turn) => ({
                                ...turn,
                                tools: [...turn.tools, { callId: event.callId, tool: event.tool, status: 'active' }],
                            })),
                        });
                        break;
                    case 'agent.tool.completed':
                        update({
                            phase: 'streaming',
                            turns: withAssistant(useConversation.getState().turns, (turn) => ({
                                ...turn,
                                tools: turn.tools.some((step) => step.callId === event.callId)
                                    ? turn.tools.map((step) => (step.callId === event.callId ? { ...step, status: event.success ? 'complete' : 'error' } : step))
                                    : [...turn.tools, { callId: event.callId, tool: event.tool, status: event.success ? 'complete' : 'error' }],
                            })),
                        });
                        break;
                    case 'agent.building':
                        update({ notice: 'Building 3D model…' });
                        break;
                    case 'agent.preview': {

                        sketches.clear();

                        playback.live(null);
                        displayedRevision = undefined;

                        pending?.abort();

                        const request = new AbortController();

                        pending = request;

                        const { sessionId, revision, requestId } = event;

                        if (requestId) reviewing = true;

                        void loadDraft({ experimentId, sessionId, revision }, request.signal)
                            .then((draft) => {

                                if (!draft || request.signal.aborted) return;
                                showingDraft = true;

                                const { samples, ...model } = draft;

                                if (!samples) displayedRevision = revision;
                                useAssembly.getState().display(model);

                                if (requestId) {

                                    afterTool = true;
                                    update({ notice: 'Preparing visual review…' });

                                    const png = renderReview(draft);

                                    return submitScreenshot({ experimentId, sessionId, requestId, revision, png });
                                }

                                if (useConversation.getState().notice === 'Building 3D model…') update({ notice: 'Preview updated. Still designing…' });
                            })
                            .catch(() => {

                                if (!request.signal.aborted) update({ notice: 'Waiting for the next preview…' });
                            });
                        break;
                    }

                    case 'agent.completed':
                        if (event.preview) {

                            built = true;
                            update({ session: undefined, notice: 'Loading model…' });
                            break;
                        }

                        update({ phase: 'idle', notice: reply.trim() ? '' : 'Request complete.' });
                        break;
                    case 'agent.failed':
                        update({ phase: 'error', notice: event.reason });
                        break;
                    case 'agent.cancelled':
                        update({ phase: 'idle', notice: 'Stopped.' });
                        break;
                }
            },
        );

        pending?.abort();

        if (reviewing && !built) {

            useAssembly.getState().display(await loadPreview(experimentId));
            showingDraft = false;

            return experimentId;
        }

        if (built) {

            const preview = await loadPreview(experimentId);

            const assessment = assessments.get(preview.iterationId ?? '');

            useAssembly.getState().display(preview);
            showingDraft = false;
            update({
                phase: 'idle',
                notice: '',
                turns: withAssistant(useConversation.getState().turns, (turn) => ({
                    ...turn,
                    result: {
                        command: { type: 'viewport.focus', partId: null },
                        ...turn.result,
                        revision: preview.revision,
                        title: assessment ? 'Tested' : (turn.result?.title ?? 'CAD'),
                        name: preview.assembly.name,
                        summary: assessment || preview.parts.map((part) => part.name).join(' · '),
                    },
                })),
            });

            return experimentId;
        }
    } catch (error) {

        update({ phase: 'error', notice: error instanceof ChatError ? error.message : 'Could not connect to the design agent. Check the server and try again.' });
    } finally {

        sketches.clear();
        playback.live(null);
        pending?.abort();

        if (showingDraft && !built) useAssembly.getState().display(saved);

        const phase = useConversation.getState().phase;

        update({ phase: phase === 'error' ? 'error' : 'idle', session: undefined });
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

    const { session, phase } = useConversation.getState();

    if (!session || !busy(phase)) return;

    const experimentId = session.experimentId;

    update({ notice: 'Stopping…' });

    try {

        await cancel(session);
    } catch {

        if (useConversation.getState().experimentId === experimentId && useConversation.getState().notice === 'Stopping…')
            update({ notice: 'Could not stop the request. Try again.' });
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
            update({ experimentId: experiment, notice: '', turns: [], phase: 'idle' });
        } else if (isError) {

            update({ notice: 'This model is unavailable. Check the server and reload.', phase: 'error' });
        } else update({ notice: 'Loading model…', phase: 'submitted' });
    }, [data, isError, experiment, restore]);
}
