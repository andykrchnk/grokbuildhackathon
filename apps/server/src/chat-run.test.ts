import { describe, expect, test } from 'bun:test';

import { ACTIVITY_MAX, type ExperimentEvent } from '@repo/types';

import { composePrompt, createRunState, decideSend, isInterrupted, reduceRunEvent, type RunState } from './chat-run.ts';

const experimentId = 'exp';

const sessionId = 'run';

let counter = 0;

function event(fields: Record<string, unknown>): ExperimentEvent {

    return { eventId: 'e' + ++counter, experimentId, sessionId, timestamp: new Date().toISOString(), ...fields } as ExperimentEvent;
}

function run(events: ExperimentEvent[], state: RunState = createRunState()) {

    return events.reduce((current, next) => reduceRunEvent({ state: current, event: next, sessionId }), state);
}

describe('reduceRunEvent', () => {

    test('appends text deltas and separates text after a tool call', () => {

        const state = run([
            event({ type: 'agent.message', message: 'Reading' }),
            event({ type: 'agent.tool.started', callId: 'c1', tool: 'Write' }),
            event({ type: 'agent.tool.completed', callId: 'c1', tool: 'Write', success: true }),
            event({ type: 'agent.message', message: 'Done' }),
            event({ type: 'agent.message', message: '.' }),
        ]);

        expect(state.content).toBe('Reading\n\nDone.');
        expect(state.tools).toEqual([{ callId: 'c1', tool: 'Write', status: 'complete' }]);
        expect(state.status).toBe('streaming');
    });

    test('a replayed event ID does not duplicate text', () => {

        const message = event({ type: 'agent.message', message: 'Hello' });

        expect(run([message, message, message]).content).toBe('Hello');
    });

    test('ignores events of other sessions and experiments without a session', () => {

        const state = run([event({ type: 'agent.message', message: 'other', sessionId: 'another' }), event({ type: 'viewport.focus', partId: 'arm', sessionId: undefined })]);

        expect(state.content).toBe('');
    });

    test('what the user adds takes its place in the reply once it is read', () => {

        const waiting = run([event({ type: 'agent.message', message: 'Building.' }), event({ type: 'agent.addition', additionId: 'a', text: 'Use steel' })]);

        expect(waiting.additions).toMatchObject([{ id: 'a', text: 'Use steel' }]);
        expect('after' in waiting.additions[0]!).toBe(false);

        const read = run([event({ type: 'agent.addition.read', additionIds: ['a', 'unknown'] }), event({ type: 'agent.message', message: 'Steel it is.' })], waiting);

        expect(read.additions).toMatchObject([{ id: 'a', after: 'Building.'.length }]);
        expect(read.content).toBe('Building.\n\nSteel it is.');
        expect(run([event({ type: 'agent.addition.read', additionIds: ['a'] })], read).additions).toBe(read.additions);
    });

    test('a failed tool without a start is recorded as an error ref', () => {

        expect(run([event({ type: 'agent.tool.completed', callId: 'c2', tool: 'Edit', success: false })]).tools).toEqual([{ callId: 'c2', tool: 'Edit', status: 'error' }]);
    });

    test('every status line stays in the log, with tools, notes and their outcome', () => {

        const state = run([
            event({ type: 'agent.progress', message: 'Sizing the wheels', kind: 'thought' }),
            event({ type: 'agent.progress', message: 'Writing the design files…', kind: 'status' }),
            event({ type: 'agent.progress', message: 'Sizing the wheels', kind: 'thought' }),
            event({ type: 'agent.tool.started', callId: 'c1', tool: 'check_design', label: 'Building the model' }),
            event({ type: 'agent.progress', message: 'Planning the ramp', kind: 'thought' }),
            event({ type: 'agent.tool.completed', callId: 'c1', tool: 'check_design', success: true, detail: '2 parts, no problems' }),
            event({ type: 'agent.tool.started', callId: 'c2', tool: 'apply_edits', label: 'Add a spring', actor: 'Spring modeler' }),
            event({ type: 'agent.progress', message: 'The seat is 12 mm wide', kind: 'note', actor: 'Spring modeler' }),
            event({ type: 'agent.failed', reason: 'Generation timed out.' }),
        ]);

        expect(state.activity.map((entry) => [entry.actor, entry.kind, entry.text, entry.detail, entry.status])).toEqual([
            [undefined, 'thought', 'Sizing the wheels', undefined, undefined],
            [undefined, 'tool', 'Building the model', '2 parts, no problems', 'complete'],
            [undefined, 'thought', 'Planning the ramp', undefined, undefined],
            ['Spring modeler', 'tool', 'Add a spring', undefined, 'error'],
            ['Spring modeler', 'note', 'The seat is 12 mm wide', undefined, undefined],
            [undefined, 'stage', 'Generation timed out.', undefined, 'error'],
        ]);
        expect(state.reason).toBe('Generation timed out.');
        // The reply's own tool list stays the lead's.
        expect(state.tools.map((tool) => tool.callId)).toEqual(['c1']);
    });

    test('a very long run drops its oldest thoughts, never its steps', () => {

        const state = run([
            event({ type: 'agent.tool.started', callId: 'first', tool: 'check_design' }),
            ...Array.from({ length: ACTIVITY_MAX + 20 }, (_, index) => event({ type: 'agent.progress', message: 'Thought ' + index, kind: 'thought' })),
        ]);

        expect(state.activity).toHaveLength(ACTIVITY_MAX);
        expect(state.activity[0]!.id).toBe('first');
        expect(state.activity.at(-1)!.text).toBe('Thought ' + (ACTIVITY_MAX + 19));
    });

    for (const [type, status] of [
        ['agent.completed', 'complete'],
        ['agent.failed', 'failed'],
        ['agent.cancelled', 'cancelled'],
    ] as const) {

        test(type + ' finishes as ' + status + ' and keeps partial text', () => {

            const state = run([event({ type: 'agent.message', message: 'partial' }), event({ type, reason: 'boom' }), event({ type: 'agent.message', message: ' late' })]);

            expect(state.status).toBe(status);
            expect(state.content).toBe('partial');
            // A run that was stopped can say where its latest version went.
            expect(state.reason).toBe(status === 'complete' ? undefined : 'boom');
        });
    }

    test('records the latest iteration of the run', () => {

        expect(run([event({ type: 'iteration.created', iterationId: 'it-1', sessionId: undefined })]).iterationId).toBe('it-1');
    });
});

describe('decideSend', () => {

    test('a new message creates its reply', () => {

        expect(decideSend({ reply: null, live: false })).toEqual({ type: 'reply' });
    });

    test('a dispatched reply is replayed, never dispatched again', () => {

        for (const status of ['streaming', 'complete', 'failed', 'cancelled'] as const)
            expect(decideSend({ reply: { sessionId: 's', status }, live: false })).toEqual({ type: 'replay' });
    });

    test('a reply another request is dispatching is busy', () => {

        expect(decideSend({ reply: { status: 'pending' }, live: true })).toEqual({ type: 'busy' });
    });

    test('an undispatched failed or abandoned reply is claimed', () => {

        expect(decideSend({ reply: { status: 'failed' }, live: false })).toEqual({ type: 'claim' });
        expect(decideSend({ reply: { status: 'pending' }, live: false })).toEqual({ type: 'claim' });
    });
});

describe('isInterrupted', () => {

    test('only open assistant messages without a live run are interrupted', () => {

        expect(isInterrupted({ message: { role: 'assistant', status: 'streaming' }, live: false })).toBe(true);
        expect(isInterrupted({ message: { role: 'assistant', status: 'pending' }, live: false })).toBe(true);
        expect(isInterrupted({ message: { role: 'assistant', status: 'streaming' }, live: true })).toBe(false);
        expect(isInterrupted({ message: { role: 'assistant', status: 'complete' }, live: false })).toBe(false);
        expect(isInterrupted({ message: { role: 'user', status: 'pending' }, live: false })).toBe(false);
    });
});

describe('composePrompt', () => {

    test('the first message is sent as is', () => {

        expect(composePrompt({ history: [], text: 'Design a lever' })).toBe('Design a lever');
    });

    test('later messages carry recent history and the saved model', () => {

        const prompt = composePrompt({
            history: [
                { role: 'user', content: 'one' },
                { role: 'assistant', content: '' },
                { role: 'assistant', content: 'Drafted' },
            ],
            text: 'two',
            modelName: 'Lever',
        });

        expect(prompt).toBe('Current CAD model: Lever. Read the two files for its geometry.\nRecent conversation:\nuser: one\nassistant: Drafted\nCurrent user request: two');
    });

    test('a restarted design explains the missing model only when a conversation describes it', () => {

        expect(composePrompt({ history: [], text: 'Design a lever', restarted: true })).toBe('Design a lever');

        const prompt = composePrompt({ history: [{ role: 'assistant', content: 'Drafted' }], text: 'two', restarted: true });

        expect(prompt).toStartWith('The earlier CAD model of this design could not be loaded');
        expect(prompt).toEndWith('Recent conversation:\nassistant: Drafted\nCurrent user request: two');
    });

    test('a message after an interrupted run says what the files hold', () => {

        const history = [
            { role: 'user' as const, content: 'one' },
            { role: 'assistant' as const, content: 'Working', status: 'failed' as const },
        ];

        expect(composePrompt({ history, text: 'continue', modelName: 'Lever' })).toContain('Your previous run stopped before it finished.');
        expect(composePrompt({ history, text: 'continue' })).not.toContain('Your previous run stopped');
    });

    test('history says what the user added during a run, also when nobody read it', () => {

        const prompt = composePrompt({
            history: [
                { role: 'user', content: 'Build a cart' },
                {
                    role: 'assistant',
                    content: '',
                    status: 'cancelled',
                    additions: [
                        { id: 'a', at: '2026-01-01T00:00:00.000Z', text: 'Use steel', after: 0 },
                        { id: 'b', at: '2026-01-01T00:01:00.000Z', text: 'Add a handle' },
                    ],
                },
            ],
            text: 'continue',
        });

        expect(prompt).toContain('user: Build a cart\nuser (added while you worked): Use steel\nuser (not read before the run ended): Add a handle\n');
    });

    test('a long history is never cut inside an emoji', () => {

        for (const pad of ['', 'x']) {

            const history = Array.from({ length: 6 }, () => ({ role: 'user' as const, content: pad + '🛠'.repeat(2000) }));

            expect(composePrompt({ history, text: 'Go' }).isWellFormed()).toBe(true);
        }
    });

    test('history keeps the last ten turns and 12,000 characters', () => {

        const history = Array.from({ length: 15 }, (_, index) => ({ role: 'user' as const, content: 'm' + index }));

        expect(composePrompt({ history, text: 'x' })).not.toContain('m4\n');
        expect(composePrompt({ history: [{ role: 'user', content: 'a'.repeat(20000) }], text: 'x' }).length).toBeLessThan(12100);
    });
});
