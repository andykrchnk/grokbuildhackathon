import { Color, DirectionalLight, PerspectiveCamera, PCFShadowMap, Scene, Vector3, WebGLRenderer } from 'three';

import { createStudio, createSurfaces, lamps, studioToneMapping } from '@/entities/assembly';

import { loadMachine } from '../model/machine-file';
import { clamp, glide, part } from '../model/timeline';

import { createCrane } from './crane';
import { createFloor, SECTION } from './floor';
import { createRover } from './rover';

import type { Act, Note, View } from './act';

const FOV = 26;

/** Seconds in which the camera walks over from one machine to the next. */
const WALK = 1.7;

/** Without a hand on the mouse or the keyboard for this long, the show ends with a finished machine. */
const REST = 180;

/** Milliseconds per picture. Slower than the first, the stage tries fewer pixels. Slower than the second in spite of that, it gives up. */
const SLOW = 24,
    HOPELESS = 60;

/** Pixels of the picture per pixel of the page. With fewer it looks blurred, and then the still one is better. */
const SHARP = 0.8;

const colors = { dark: '#0b0c0e', light: '#eceef1' };

const makers = [createCrane, createRover];

export interface Caption {
    /** Which machine is on the stage. */
    act: number;
    /** Seconds since it came. Below zero in the opening, which starts with the finished one. */
    time: number;
    note: Note;
    /** How much of its time is over, from 0 to 1. */
    progress: number;
}

export interface StageOptions {
    /** The packed designs in the order in which they come. */
    urls: string[];
    dark: boolean;
    /** Phones get plainer surfaces, smaller shadows and fewer pixels. */
    simple: boolean;
    /** Runs after every picture. */
    onDraw: (caption: Caption) => void;
    /** The graphics card is gone or too slow. */
    onFail: () => void;
}

export interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

export type Stage = Awaited<ReturnType<typeof createStage>>;

/**
 * The sign-in screen's machines as a live scene. Resolves with the first picture on the canvas,
 * which is the same as the still one, and moves only after `play`.
 */
export async function createStage({ urls, dark: startsDark, simple, onDraw, onFail }: StageOptions, signal: AbortSignal) {

    const first = await loadMachine(urls[0], signal);

    const canvas = document.createElement('canvas');

    const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });

    renderer.toneMapping = studioToneMapping();
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.localClippingEnabled = true;

    const surfaces = createSurfaces({ simple });

    const scene = new Scene();

    const camera = new PerspectiveCamera(FOV, 1, 1, 90);

    const floor = createFloor();

    const key = new DirectionalLight();

    const rim = new DirectionalLight();

    key.position.set(...lamps.key.at);
    rim.position.set(...lamps.rim.at);
    key.castShadow = true;
    key.shadow.mapSize.setScalar(simple ? 1024 : 2048);
    key.shadow.bias = -0.0003;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = simple ? 1.5 : 3;
    Object.assign(key.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 1, far: 28 });
    scene.add(floor.group, key, rim);

    const acts: (Act | undefined)[] = [];

    let current = 0;

    let time = 0;

    /** Runs on through every act, so the camera never jumps. */
    let drift = 0;

    /** Where the camera and the ground were when this act began. */
    let before: { view: View; ground: [number, number] } | undefined;

    let studio: ReturnType<typeof createStudio> | undefined;

    let dark = startsDark;

    let frame = 0;

    let last = 0;

    let ratio = Math.min(window.devicePixelRatio, simple ? 1.75 : 2);

    let size = { canvas: { width: 1, height: 1 }, frame: { x: 0, y: 0, width: 1, height: 1 } as Box };

    const pointer = { x: 0, y: 0, atX: 0, atY: 0 };

    let touched = 0;

    function light() {

        studio?.dispose();
        studio = createStudio(renderer, dark);
        scene.environment = studio.texture;
        renderer.setClearColor(new Color(colors[dark ? 'dark' : 'light']), 1);
        key.intensity = lamps.key[dark ? 'dark' : 'light'];
        rim.intensity = lamps.rim[dark ? 'dark' : 'light'];
        floor.setDark(dark);
        acts.forEach((act) => act?.setDark(dark));
    }

    async function build(order: number, machine: Awaited<ReturnType<typeof loadMachine>>) {

        const act = makers[order](machine, surfaces);

        act.setDark(dark);
        act.pose(act.opening);
        scene.add(act.group);
        await renderer.compileAsync(scene, camera);
        act.group.visible = false;
        acts[order] = act;

        return act;
    }

    function shot(act: Act): { view: View; ground: [number, number] } {

        const view = act.view(time);

        const [x, y] = act.ground(time);

        const walked = before ? glide(part(time, 0, WALK)) : 1;

        if (!before || walked >= 1) return { view, ground: [x, y] };

        const mix = (from: number, to: number) => from + (to - from) * walked;

        return {
            view: {
                turn: mix(before.view.turn, view.turn),
                height: mix(before.view.height, view.height),
                span: mix(before.view.span, view.span),
                target: view.target.map((value, i) => mix(before!.view.target[i], value)) as View['target'],
            },
            ground: [mix(before.ground[0], x), mix(before.ground[1], y)],
        };
    }

    const target = new Vector3();

    function draw() {

        const act = acts[current];

        if (!act) return;

        const { view, ground } = shot(act);

        const turn = view.turn + 0.1 * Math.sin(drift * 0.17) + pointer.atX * 0.09;

        const height = view.height + 0.022 * Math.sin(drift * 0.23) - pointer.atY * 0.035;

        const distance = view.span / 2 / Math.tan((FOV * Math.PI) / 360);

        act.pose(time);
        floor.move(...ground);
        target.set(...view.target);
        camera.position
            .set(Math.cos(height) * Math.sin(turn), Math.sin(height), Math.cos(height) * Math.cos(turn))
            .multiplyScalar(distance)
            .add(target);
        camera.lookAt(target);
        renderer.render(scene, camera);
        onDraw({ act: current, time, note: act.note(time), progress: clamp(time / act.duration) });
    }

    function enter(order: number, start: number) {

        const leaving = acts[current];

        if (leaving && order !== current) {

            const { view, ground } = shot(leaving);

            // Only what the ground looks like counts, and the grid repeats.
            before = { view, ground: [ground[0] % SECTION, ground[1]] };
            leaving.group.visible = false;
        }

        current = order;
        time = start;
        acts[order]!.group.visible = true;
    }

    function advance(delta: number) {

        const act = acts[current]!;

        const whole = act.whole;

        const next = time + delta;

        drift += delta;

        // Quick at first and slow at the end, whatever the frame rate.
        const follow = 1 - Math.exp(-delta * 3.2);

        pointer.atX += (pointer.x - pointer.atX) * follow;
        pointer.atY += (pointer.y - pointer.atY) * follow;

        if (time < 0 && next >= 0) time = act.resume + next;
        else if (next >= act.duration) {

            const order = (current + 1) % makers.length;

            enter(acts[order] ? order : current, 0);
        } else if (time < whole && next >= whole && performance.now() - touched > REST * 1000) {

            time = whole;
            halt();
        } else time = next;
    }

    // Pictures and milliseconds since the last look at the speed.
    let pace = { count: 0, spent: 0 };

    /** The last try with fewer pixels: what it was before. `null` once that did not help. */
    let tried: { ratio: number; mean: number } | undefined | null;

    function judge(spent: number) {

        // A tab that was away or a machine that was busy for a moment says nothing about the speed.
        if (spent > 250) return;

        pace.count++;
        pace.spent += spent;

        if (pace.count < 50) return;

        const mean = pace.spent / pace.count;

        pace = { count: 0, spent: 0 };

        if (tried && mean > tried.mean * 0.9) {

            // Not the pixels are slow. Phones that save their battery, for example, draw 30 pictures a second at most.
            ratio = tried.ratio;
            tried = null;
            fit();
        } else if (mean > HOPELESS && (tried === null || ratio <= SHARP)) {

            halt();
            onFail();
        } else if (mean > SLOW && tried !== null && ratio > SHARP) {

            tried = { ratio, mean };
            ratio = Math.max(SHARP, ratio * 0.75);
            fit();
        }
    }

    function tick(now: number) {

        frame = requestAnimationFrame(tick);

        const spent = now - last;

        last = now;
        judge(spent);

        if (!frame) return;

        advance(Math.min(spent, 50) / 1000);
        draw();
    }

    function halt() {

        cancelAnimationFrame(frame);
        frame = 0;
    }

    function run() {

        if (frame) return;

        last = performance.now();
        pace = { count: 0, spent: 0 };
        frame = requestAnimationFrame(tick);
    }

    function fit() {

        const { canvas: whole, frame: box } = size;

        renderer.setPixelRatio(ratio);
        renderer.setSize(whole.width, whole.height, false);
        // The machine fills the frame, and the canvas around it shows what lies beyond.
        camera.aspect = box.width / box.height;
        camera.setViewOffset(box.width, box.height, -box.x, -box.y, whole.width, whole.height);
        surfaces.resize(box.height);
    }

    let playing = false;

    /** Moves only while somebody can see it and wants it to. */
    function settle() {

        if (playing && !document.hidden) run();
        else halt();
    }

    function wake() {

        touched = performance.now();

        if (!frame) settle();
    }

    function lean(event: PointerEvent) {

        wake();

        if (event.pointerType !== 'mouse') return;

        pointer.x = clamp((event.clientX / window.innerWidth) * 2 - 1, -1, 1);
        pointer.y = clamp((event.clientY / window.innerHeight) * 2 - 1, -1, 1);
    }

    function lose(event: Event) {

        event.preventDefault();
        halt();
        onFail();
    }

    light();

    function dispose() {

        halt();
        window.removeEventListener('pointermove', lean);
        window.removeEventListener('keydown', wake);
        document.removeEventListener('visibilitychange', settle);
        canvas.removeEventListener('webglcontextlost', lose);
        acts.forEach((act) => act?.dispose());
        floor.dispose();
        surfaces.dispose();
        studio?.dispose();
        renderer.dispose();
        // The workspace opens a scene of its own right after the sign-in, and browsers allow only a few.
        renderer.forceContextLoss();
    }

    const opening = await build(0, first);

    if (signal.aborted) {

        dispose();
        signal.throwIfAborted();
    }

    enter(0, opening.opening);

    window.addEventListener('pointermove', lean, { passive: true });
    window.addEventListener('keydown', wake);
    document.addEventListener('visibilitychange', settle);
    canvas.addEventListener('webglcontextlost', lose);
    touched = performance.now();

    // The other machines come while the first one is on the stage. Without them it stays alone.
    urls.slice(1).forEach(async (url, i) => {

        try {

            const machine = await loadMachine(url, signal);

            if (!signal.aborted) await build(i + 1, machine);
        } catch {

            // Nobody waits for it.
        }
    });

    return {
        resize: (whole: { width: number; height: number }, box: Box) => {

            size = { canvas: whole, frame: box };
            fit();
            draw();
        },
        setDark: (value: boolean) => {

            if (value === dark) return;

            dark = value;
            light();
            draw();
        },
        play: () => {

            playing = true;
            wake();
        },
        pause: () => {

            playing = false;
            settle();
        },
        /** Brings a machine onto the stage, at any second of its act. False while it is still on its way. */
        show: (order: number, moment = 0) => {

            if (!acts[order]) return false;

            enter(order, moment);
            draw();

            return true;
        },
        canvas,
        dispose,
    };
}
