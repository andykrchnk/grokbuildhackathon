import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { changeInstructions } from '@repo/harness';
import type { AgentProvider, HostTool, HostToolResult, RunOptions } from '@repo/agent';
import type { AgentEvent, AgentRequest } from '@repo/types';

// A scripted stand-in for the AI model, for local development without an API key. It answers
// every request with the same small rover, but builds it with the real tools and the real team,
// so the compiler, the simulation, the messages between agents and the whole UI can be tried.

const BASE = `import { makeBox, makeCylinder } from 'replicad';

// Shared dimensions in mm: wheels, mast and deck are placed from these.
const AXLE_X = 70;
const AXLE_Y = 32;
const PIN_RADIUS = 4;
const DECK_Y = 50;

function makeChassis() {

    const shell = makeBox([-100, 26, -46], [100, DECK_Y, 46]).fillet(6, (edge) => edge.inDirection('Y'));

    let body = shell.cut(makeBox([-95, 31, -41], [95, 60, 41]));

    for (const x of [-AXLE_X, AXLE_X]) {

        for (const side of [-1, 1]) {

            body = body.fuse(makeCylinder(PIN_RADIUS, 27, [x, AXLE_Y, side * 43], [0, 0, side]));
        }
    }

    return body;
}

// helpers

export function design() {

    const chassis = makeChassis();

    // solids

    return {
        chassis,
        // parts
    };
}
`;

const DECK = `function makeDeck() {

    const plate = makeBox([-96, DECK_Y, -42], [96, DECK_Y + 3, 42]).fillet(4, (edge) => edge.inDirection('Y'));

    // Vent slots over the electronics bay.
    return [-60, -48, -36].reduce((deck, x) => deck.cut(makeBox([x, DECK_Y - 1, -24], [x + 5, DECK_Y + 4, 24])), plate);
}

// helpers`;

const WHEEL = `function makeWheel() {

    const tire = makeCylinder(32, 18, [0, 0, -9], [0, 0, 1]).fillet(3);

    const recess = makeCylinder(23, 5, [0, 0, 5], [0, 0, 1]).cut(makeCylinder(9, 5, [0, 0, 5], [0, 0, 1]));

    let wheel = tire.cut(recess).cut(makeCylinder(PIN_RADIUS + 0.2, 20, [0, 0, -10], [0, 0, 1]));

    for (let i = 0; i < 5; i++) {

        const angle = (i / 5) * 2 * Math.PI;

        wheel = wheel.cut(makeCylinder(4.5, 20, [16 * Math.cos(angle), 16 * Math.sin(angle), -10], [0, 0, 1]));
    }

    // tread

    return wheel;
}

// helpers`;

const TREAD = `// Grooves across the tire give it grip.
    for (let i = 0; i < 16; i++) {

        wheel = wheel.cut(makeBox([30, -1.5, -10], [34, 1.5, 10]).rotate((i * 360) / 16, [0, 0, 0], [0, 0, 1]));
    }`;

const MAST = `function makeMast() {

    const y = DECK_Y + 3;

    const flange = makeCylinder(13, 4, [40, y, 0], [0, 1, 0]).fillet(1);

    return flange.fuse(makeCylinder(6, 40, [40, y + 2, 0], [0, 1, 0])).fuse(makeCylinder(PIN_RADIUS, 20, [40, y + 40, 0], [0, 1, 0]));
}

function makeHead() {

    const body = makeBox([-12, -9, -22], [14, 9, 22]).fillet(3);

    const eyes = [-11, 11].map((z) => makeCylinder(6.5, 5, [13, 0, z], [1, 0, 0]).cut(makeCylinder(5, 3, [16, 0, z], [1, 0, 0])));

    return body
        .fuse(eyes[0])
        .fuse(eyes[1])
        .cut(makeCylinder(PIN_RADIUS + 0.2, 20, [0, -10, 0], [0, 1, 0]));
}

// helpers`;

const still = { x: 0, y: 0, z: 0, w: 1 };

const at = (x: number, y: number, z: number) => ({ position: { x: x / 1000, y: y / 1000, z: z / 1000 }, rotation: still });

const aluminium = { name: 'Aluminium', density: 2700, friction: 0.45, restitution: 0.3 };

const rubber = { name: 'Rubber', density: 1100, friction: 1, restitution: 0.3, color: '#27282c' };

const part = (id: string, name: string, geometry: string, material: object, transform = at(0, 0, 0)) => ({ id, name, geometry, motion: 'dynamic', material, transform });

const wheels = [
    ['wheel_fl', 'Front left wheel', 70, 60],
    ['wheel_fr', 'Front right wheel', 70, -60],
    ['wheel_rl', 'Rear left wheel', -70, 60],
    ['wheel_rr', 'Rear right wheel', -70, -60],
] as const;

const axle = ([id, , x, z]: (typeof wheels)[number]) => ({
    id: 'axle_' + id.slice(6),
    type: 'revolute',
    partA: 'chassis',
    partB: id,
    frameA: at(x, 32, z),
    frameB: at(0, 0, 0),
    axis: { x: 0, y: 0, z: 1 },
    motor: { targetVelocity: -7, maxTorque: 0.12 },
});

const fixed = (id: string, partB: string, partA: string, x: number, y: number, z: number) => ({ id, type: 'fixed', partA, partB, frameA: at(x, y, z), frameB: at(x, y, z) });

/** Text edits that add a helper, call it and return its solid. */
const add = (helper: string, ...names: [solid: string, maker: string][]) => [
    { file: 'design.ts', old_text: '// helpers', new_text: helper },
    { file: 'design.ts', old_text: '// solids', new_text: names.map(([solid, maker]) => 'const ' + solid + ' = ' + maker + '();\n\n    ').join('') + '// solids' },
    { file: 'design.ts', old_text: '// parts', new_text: names.map(([solid]) => solid + ',\n        ').join('') + '// parts' },
];

interface Actor {
    request: AgentRequest;
    /** Ends the demo when the step fails, unless it `mayFail`. */
    use: (tool: string, input?: object, options?: { mayFail?: boolean }) => Promise<HostToolResult>;
    think: (text: string) => Promise<void>;
    say: (text: string) => void;
    /** Waits until something new arrives, or gives up. */
    listen: () => Promise<string>;
    /** Ends the turn; resolves with what woke the agent, or nothing when the run is over. */
    rest: (report: string) => Promise<string | undefined>;
}

/** Bolted to the deck by the bottom of its flange, a firm push with one hand against the pin at its top. */
const mastTest = {
    part: 'mast',
    name: 'Push of a hand',
    holds: [{ on: [[40, 53, 0]], label: 'Bolted to the deck' }],
    loads: [{ on: [[40 + 4, 104, 0]], force: [0, 0, 50], label: 'Hand from the side' }],
    required_safety: 2,
};

/** What the stress test of the mast measured, in a sentence. A mast that cannot be tested is no reason to lose the rover. */
async function testMast({ use }: Pick<Actor, 'use'>) {

    const result = await use('stress_test', mastTest, { mayFail: true });

    if (result.isError) return 'The mast could not be stress tested.';

    const { result: outcome, safety, deflection, doubts } = JSON.parse(result.text) as { result: string; safety: number; deflection: { mm: number }; doubts: string[] };

    return (
        'I pushed the mast sideways with 50 N in a stress test: it would take ' +
        safety +
        ' times that before it fails, and it bends by ' +
        deflection.mm +
        ' mm. That is an estimate for the mast alone' +
        (outcome === 'Rough estimate' ? ', and a rough one: ' + doubts[0]![0]!.toLowerCase() + doubts[0]!.slice(1) : '.')
    );
}

const scripts: Record<string, (actor: Actor) => Promise<void>> = {
    async Wheels({ use, think, rest }) {

        await think('Sizing the wheels from the axle height');
        await use('apply_edits', {
            summary: 'Add the front wheels',
            edits: add(WHEEL, ['wheel', 'makeWheel']),
            parts: wheels.slice(0, 2).map(([id, name, x, z]) => part(id, name, 'wheel', rubber, at(x, 32, z))),
            joints: wheels.slice(0, 2).map(axle),
        });
        await use('send_message', { text: 'Wheels are 64 mm across and 18 mm wide. Their outer faces are at z = ±69 mm, so keep everything else inside z = ±48 mm.' });
        await use('apply_edits', {
            summary: 'Add the rear wheels and their motors',
            parts: wheels.slice(2).map(([id, name, x, z]) => part(id, name, 'wheel', rubber, at(x, 32, z))),
            joints: wheels.slice(2).map(axle),
        });
        await use('measure_design', { between: ['chassis', 'wheel_fl'] });

        let wish = await rest('Four wheels, 64 mm across, on 8 mm axle pins with 0.2 mm radial clearance. All four are driven.');

        while (wish) {

            await think('Adding the tread the review asked for');
            await use('apply_edits', { summary: 'Cut a tread into the tires', edits: [{ file: 'design.ts', old_text: '// tread', new_text: TREAD }] });
            await use('send_message', { to: 'Review', text: 'wheel_fl, wheel_fr, wheel_rl and wheel_rr now have 16 grooves, 3 mm wide and 2 mm deep. Please look again.' });
            wish = await rest('The tires have a tread now: 16 grooves, 2 mm deep.');
        }
    },
    async Mast({ use, think, rest }) {

        await think('Planning a mast with a turning head');
        await use('ask_teammate', { to: 'Lead', question: 'Where can the mast stand on the deck, and how high may head reach?' });
        await use('apply_edits', {
            summary: 'Add the sensor mast with a turning head',
            edits: add(MAST, ['mast', 'makeMast'], ['head', 'makeHead']),
            parts: [
                part('mast', 'Mast', 'mast', { ...aluminium, color: '#cdd2d8' }),
                part('head', 'Sensor head', 'head', { name: 'ABS plastic', density: 1050, friction: 0.5, color: '#f0b429' }, at(40, 103, 0)),
            ],
            joints: [
                fixed('mast_mount', 'mast', 'deck', 40, 53, 0),
                {
                    id: 'head_turn',
                    type: 'revolute',
                    partA: 'mast',
                    partB: 'head',
                    frameA: at(40, 103, 0),
                    frameB: at(0, 0, 0),
                    axis: { x: 0, y: 1, z: 0 },
                    motor: { targetVelocity: 1.2, maxTorque: 0.05 },
                },
            ],
        });
        await use('view_design', { views: ['front', 'iso'], parts: ['mast', 'head'] });

        while (await rest('The mast stands at x = 40 mm. Its head turns on an 8 mm pin with 0.2 mm radial clearance and reaches y = 112 mm.'));
    },
    async Review({ use, think, listen, rest }) {

        await think('Waiting for the first parts');

        let seen = '';

        while (!(/wheel_rl/.test(seen) && /head/.test(seen))) {

            const news = await listen();

            if (!news) break;
            seen += news;
        }

        await use('view_design', { views: ['iso', 'front', 'top'] });
        await use('measure_design', { seconds: 2 });
        await use('send_message', {
            to: 'Wheels',
            text: 'The tires are smooth and would slip on gravel. Please cut a tread into wheel_fl, wheel_fr, wheel_rl and wheel_rr, about 2 mm deep.',
        });

        let again = await rest('Proportions are right and nothing collides. I asked Wheels for a tread.');

        while (again) {

            await use('view_design', { views: ['iso'], parts: ['wheel_fl'], section: { axis: 'z', atMm: 60 } });
            again = await rest('The tread is in and looks right. No open problems.');
        }
    },
};

async function lead({ request, use, think, say, listen, rest }: Actor) {

    const files = await Promise.all(['design.ts', 'assembly.json'].map((name) => readFile(join(request.workspace, name), 'utf8')));

    // The review of a finished draft only looks; repeating the change would undo it.
    if (request.visualReview) {

        await use('view_design', { views: ['iso'] });

        return;
    }

    if (files[0]!.trim()) return change({ use, think, rest }, files[1]!);

    await think('Splitting the rover into chassis, wheels and sensor mast');
    say('I will build a small four-wheel rover: first the chassis with its axles, then a team adds the wheels and a sensor mast while I close the deck.');
    await use('set_environment', { gravity: 'earth', features: [{ type: 'ground' }] });
    await use('apply_edits', {
        summary: 'Build the chassis with four axle pins',
        name: 'Demo rover',
        edits: [{ file: 'design.ts', old_text: '', new_text: BASE }],
        parts: [part('chassis', 'Chassis', 'chassis', { ...aluminium, color: '#5b6b7f' })],
    });
    await use('delegate', {
        tasks: [
            {
                name: 'Wheels',
                role: 'modeler',
                title: 'Build and drive the four wheels',
                goal: 'Four driven wheels on the axle pins at x = ±70, y = 32 mm.',
                parts: wheels.map(([id]) => id),
            },
            {
                name: 'Mast',
                role: 'mechanism',
                title: 'Build a sensor mast with a turning head',
                goal: 'A mast on the deck with a head that turns about Y.',
                parts: ['mast', 'head'],
            },
            { name: 'Review', role: 'reviewer', title: 'Check looks, fits and motion', goal: 'Look at the whole rover and ask for improvements.' },
        ],
    });
    await use('apply_edits', {
        summary: 'Close the chassis with a vented deck',
        edits: add(DECK, ['deck', 'makeDeck']),
        parts: [part('deck', 'Deck', 'deck', { ...aluminium, color: '#d7dbe0' })],
        joints: [fixed('deck_mount', 'deck', 'chassis', 80, 50, 41.5)],
    });

    const news = await listen();

    if (/asks you/.test(news)) await use('send_message', { to: 'Mast', text: 'Put it at x = 40, z = 0 on deck, whose top is at y = 53 mm. Stay under y = 120 mm.' });

    for (let waited = await use('wait_for_team'); /still working/i.test(waited.text); waited = await use('wait_for_team'));

    await use('view_design', { views: ['iso', 'right', 'top'] });
    await use('run_simulation', { seconds: 4, part: 'chassis', axis: 'x' });

    const strength = await testMast({ use });

    const reply =
        'The rover is ready: chassis and deck by me, wheels with a tread by **Wheels**, a turning sensor head by **Mast**, checked by **Review**. It drives forward on all four wheels. ' +
        strength +
        '\n\nThis was the demo, a script without an AI model. To design for real, press **Demo** below and connect Grok Build, an API key or your own server.';

    let more = await rest(reply);

    while (more) more = await rest(reply);
}

/** Any later request: one visible change, so follow-ups can be tried too. */
async function change({ use, think, rest }: Pick<Actor, 'use' | 'think' | 'rest'>, assembly: string) {

    const { parts } = JSON.parse(assembly) as { parts: { id: string; material: { color?: string } }[] };

    const target = parts.find((item) => item.id === 'head') ?? parts[0]!;

    const color = target.material.color === '#f0b429' ? '#e5484d' : '#f0b429';

    await think('Looking at the current design');
    await use('view_design', { views: ['iso'] });
    await use('apply_edits', { summary: 'Recolor ' + target.id, parts: [{ ...target, material: { ...target.material, color } }] });
    await use('run_simulation', { seconds: 3 });

    // Any design can get here, but only the mast of the demo rover fits the test.
    const strength = ['mast', 'deck', 'head'].every((id) => parts.some((item) => item.id === id)) ? ' ' + (await testMast({ use })) : '';

    await rest(
        'I recolored `' +
            target.id +
            '` and ran the simulation again.' +
            strength +
            ' This is the local demo, a scripted run without an AI model, so it makes the same kind of change whatever you ask.',
    );
}

const answers = [
    [
        'suggestions',
        {
            suggestions: [
                { kind: 'improve', title: 'Add wheel suspension', prompt: 'Add a spring suspension to each of the four wheels with 8 mm of travel, keeping the axle positions.' },
                {
                    kind: 'test',
                    title: 'Stress test the mast',
                    prompt: 'Stress test the mast with 5 kg pulling sideways at its top and tell me whether it has a safety factor of 2.',
                },
                { kind: 'extend', title: 'Add a front gripper', prompt: 'Add a two-finger gripper to the front of the chassis that can hold a 30 mm cube.' },
                { kind: 'material', title: 'Make it lighter', prompt: 'Change the chassis and deck to carbon fibre and tell me how much mass that saves.' },
            ],
        },
    ],
    ['name', { name: 'Four-wheel rover' }],
    ['rest', { word: '', rest: ' and check that nothing collides while it drives' }],
] as const;

// For a design of another provider: the one thing the script does to all of them.
const anyDesign = {
    suggestions: [{ kind: 'material', title: 'Change a color', prompt: 'Give one part another color and run the simulation again.' }],
};

// The spokesperson: enough of a conversation to try listening, speaking, passing a request on and stopping.
function talkAnswer(message: string) {

    const said = /<message>([\s\S]*)<\/message>/.exec(message)?.[1]?.trim() ?? '';

    const working = message.includes('Run: WORKING NOW');

    const answer = (say: string, action = 'answer', request = '') => ({
        say,
        action,
        request,
        mentions: [
            { text: 'chassis', kind: 'part', name: 'chassis' },
            { text: 'deck', kind: 'part', name: 'deck' },
            { text: 'Wheels', kind: 'agent', name: 'Wheels' },
            { text: 'Mast', kind: 'agent', name: 'Mast' },
            { text: 'sensor head', kind: 'part', name: 'Sensor head' },
        ],
    });

    if (message.includes('<event>finished'))
        return answer('The rover is done. Wheels fitted four driven wheels, Mast added the sensor head, and it drives forward without tipping.');

    if (message.includes('<event>progress')) return answer('Mast is still working on the sensor head.');

    if (/\b(stop|cancel)\b/i.test(said) && working) return answer('Okay, we are stopping the work.', 'stop');

    if (/\b(bye|goodbye)\b/i.test(said)) return answer('Talk to you later.', 'leave');

    if (/\b(build|make|add|change|test)\b/i.test(said))
        return answer(working ? 'Got it, that comes right after the current run.' : 'On it. We are starting with the chassis.', 'send', said);

    return answer('The chassis carries the deck, Wheels keeps it rolling and Mast looks after the sensor head. What should we change?');
}

// Roles around a run that only read and answer: the plan has nothing to test, so nothing is repaired.
const noChanges = JSON.stringify({ changes: [] });

/** The rover in outlines, one part on each line, as the quick sketch at the start of a run wants it. */
const sketch = [
    { id: 'chassis', name: 'Chassis', shapes: [{ type: 'box', center: [0, 38, 0], size: [200, 24, 92] }] },
    ...wheels.map(([id, name, x, z]) => ({ id, name, shapes: [{ type: 'rod', from: [x, 32, z - 9], to: [x, 32, z + 9], radius: 32 }] })),
    { id: 'mast', name: 'Sensor mast', shapes: [{ type: 'rod', from: [40, 50, 0], to: [40, 104, 0], radius: 6 }] },
]
    .map((shape) => JSON.stringify(shape) + '\n')
    .join('');

const sideAnswers: Partial<Record<string, string>> = {
    sketch,
    planner: JSON.stringify({ seconds: 4, part: 'chassis', axis: 'x', driver: null, checks: [], unsupported: [] }),
    observer: 'The rover drives forward in every frame.',
    repair: '{}',
};

/** `pace` stretches the pauses between steps; 0 runs without any. */
export function createDemoProvider({ pace = 1 }: { pace?: number } = {}): AgentProvider {

    const sessions = new Map<string, AbortController>();

    return {
        hostTools: true,
        async *run(request, tools: readonly HostTool[] = [], { inbox, standby }: RunOptions = {}) {

            const controller = new AbortController();

            const { signal } = controller;

            sessions.set(request.sessionId, controller);

            const queue: AgentEvent[] = [];

            let wake = () => {};

            function emit(event: { type: AgentEvent['type'] } & Record<string, unknown>) {

                const { sessionId, experimentId } = request;

                queue.push({ eventId: crypto.randomUUID(), sessionId, experimentId, timestamp: new Date().toISOString(), ...event } as AgentEvent);
                wake();
            }

            const pause = (ms: number) => delay(ms * pace, undefined, { signal });

            // What arrived with a tool result, until the script asks for it.
            let unread = '';

            /** Answers what the user wrote during the run, which no script can foresee; the rest is news from the team. */
            const answer = (news: string) => {

                if (!news.includes('The user wrote to you while you work')) return news;

                const [said] = news.slice(news.indexOf('The user wrote to you while you work')).match(/(?<=<user_message>\n)[\s\S]*?(?=\n<\/user_message>)/) ?? [''];

                emit({
                    type: 'agent.message',
                    message:
                        '\n\nI read your message “' +
                        said +
                        '”. An AI model would work it in now. This scripted demo only shows where it arrives and goes on with the first request.\n\n',
                });

                return news.slice(0, news.indexOf('The user wrote to you while you work')).trim();
            };

            const collect = () => {

                unread += answer(inbox?.() ?? '');
            };

            const actor: Actor = {
                request,
                async use(name, input = {}, { mayFail = false } = {}) {

                    signal.throwIfAborted();

                    const tool = tools.find((item) => item.name === name);

                    if (!tool) throw new Error('The demo needs the tool ' + name);

                    const callId = crypto.randomUUID();

                    emit({ type: 'agent.tool.started', callId, tool: name, label: tool.label?.(input) });
                    await pause(700);

                    const result = await tool.run(input, signal);

                    emit({ type: 'agent.tool.completed', callId, tool: name, success: !result.isError, detail: result.detail });

                    // A script that no longer fits the tools must not look like a finished design.
                    if (result.isError && !mayFail) throw new Error('Demo step ' + name + ' failed: ' + result.text.slice(0, 300));
                    collect();
                    await pause(500);

                    return result;
                },
                async think(text) {

                    emit({ type: 'agent.progress', kind: 'thought', message: text });
                    await pause(1500);
                },
                say: (message) => emit({ type: 'agent.message', message }),
                async listen() {

                    for (let i = 0; i < 600 && !unread; i++) {

                        await delay(50, undefined, { signal });
                        collect();
                    }

                    const news = unread;

                    unread = '';

                    return news;
                },
                async rest(report) {

                    emit({ type: 'agent.message', message: report });

                    for (;;) {

                        // The report must be read before the agent counts as done.
                        while (queue.length) await delay(5, undefined, { signal });

                        const more = await standby?.(signal);

                        if (!more) return undefined;

                        const news = answer(more);

                        // What is left is work for the script. A question whether all is done has one answer here.
                        if (news && !news.includes('write only the word DONE')) return news;

                        if (news) emit({ type: 'agent.message', message: 'DONE' });
                    }
                },
            };

            emit({ type: 'agent.started' });

            const name = request.role === 'specialist' ? /You are "([^"]+)"/.exec(request.instructions)?.[1] : undefined;

            // Nor does a later message change a target.
            const fixed = request.instructions.startsWith(changeInstructions) ? noChanges : sideAnswers[request.role ?? ''];

            const script = fixed ? async ({ say }: Actor) => say(fixed) : name ? scripts[name] : lead;

            let done = false;

            let failure: unknown;

            void (script ? script(actor) : Promise.reject(new Error('Unknown demo role')))
                .catch((error: unknown) => {

                    failure = error;
                })
                .finally(() => {

                    done = true;
                    wake();
                });

            try {

                for (;;) {

                    while (queue.length) yield queue.shift()!;

                    if (done) break;

                    await new Promise<void>((resolve) => {

                        wake = resolve;

                        if (queue.length || done) resolve();
                    });
                }

                // Stopping is not a failure; the caller already knows.
                if (failure && !signal.aborted) throw failure;
            } finally {

                controller.abort();
                sessions.delete(request.sessionId);
            }
        },
        async ask({ schema, message, signal }) {

            await delay(400 * pace, undefined, { signal });

            const fields = Object.keys((schema?.properties ?? {}) as object);

            if (fields.includes('say')) return JSON.stringify(talkAnswer(message));

            const planned = answers.find(([field]) => fields.includes(field))?.[1];

            // The others speak of the wheels, the mast and the chassis of the demo rover.
            const answer = planned && 'suggestions' in planned && !/\bchassis\b/i.test(message) ? anyDesign : planned;

            // Enhance has no schema and wants the better prompt itself.
            return answer
                ? JSON.stringify(answer)
                : message
                      .replace(/<[^>]+>/g, ' ')
                      .trim()
                      .split('\n')
                      .at(-1)!
                      .trim() + ' Keep the current parts and check the clearances afterwards.';
        },
        async cancel(sessionId) {

            sessions.get(sessionId)?.abort();
        },
    };
}
