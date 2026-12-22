import { useEffect, useRef, type CSSProperties } from 'react';

import { cn } from '@/shared/lib/utils';

import type { MotionValue } from 'motion/react';

// Adapted from React Bits' SignalOrb (https://reactbits.dev). It reads the loudness every
// frame instead of through React, and glides to a new color.

export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking';

const rates = { idle: 0.065, listening: 0.44, thinking: 0.82, speaking: 0.94 };

const FRAGMENT = `#version 300 es
precision highp float;
uniform float time;
uniform vec2 resolution;
uniform vec3 tint;
uniform vec3 light;
uniform vec2 cursor;
uniform vec4 motion;
uniform float intensity;
out vec4 color;

float grain(vec2 p) {
  vec3 q = fract(p.xyx * vec3(0.1031, 0.103, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(grain(i), grain(i + vec2(1, 0)), f.x),
             mix(grain(i + vec2(0, 1)), grain(i + 1.0), f.x), f.y) - 0.5;
}

float haze(vec2 p) {
  mat2 m = mat2(1.69, 1.27, -1.27, 1.69);
  return noise(p) + 0.48 * noise(m*p) + 0.24 * noise(m*m*p) + 0.12 * noise(m*m*m*p);
}

float speechRipple(float a, float t, float energy) {
  float roll = sin(2.0*a + t*3.1 + 0.6*sin(2.4*t));
  float swell = sin(3.0*a - t*3.9 + 1.2*sin(1.9*t));
  float ripple = sin(5.0*a + t*5.8 + roll) + 0.5*sin(7.0*a - t*4.4 + swell);
  return (0.51 + 0.49*energy) * (0.038*roll + 0.045*swell + 0.019*ripple);
}

void main() {
  vec2 uv = gl_FragCoord.xy / resolution.x * 2.0 - 1.0;
  float t = time;
  float energy = motion.x, listen = motion.y, wave = motion.z, speak = motion.w;
  float small = 1.0 - smoothstep(36.0, 124.0, resolution.y);
  float radius = 0.84 + 0.024*listen + 0.006*sin(t*2.0) + energy*0.076 - 0.018*speak;
  float ripple = speechRipple(atan(uv.y, uv.x + 0.00001), t, energy);
  ripple *= speak * smoothstep(0.0, 0.68, length(uv));
  float peak = max(0.0, radius + ripple - 0.92);
  radius += ripple - peak * peak / (peak + 0.07);

  vec2 p = uv / radius;
  float phase = (5.1 - small*0.4)*p.x - 3.2*t + 0.34*sin(p.x*2.4 + t*1.6) - cursor.x*0.7;
  float crest = sin(phase);
  float swell = 0.5 + 0.5*sin(2.2*t);
  p /= vec2(1.0 + wave*0.032, 1.0 - wave*0.059);
  p.y -= wave * (0.03 + 0.019*swell) * crest;
  float d = length(p) - 1.0;
  float aa = max(1.0/resolution.x, 0.5*fwidth(d));
  float coverage = 1.0 - smoothstep(-aa, aa, d);
  if (coverage <= 0.0) { color = vec4(0.0); return; }

  vec3 mist = mix(light, vec3(1.0), 0.65);
  vec3 deep = tint * vec3(0.17, 0.14, 0.28);
  float z = sqrt(max(0.0, 1.0 - dot(p, p)));
  float arc = 1.0 - z;
  vec2 q = p - cursor * vec2(0.12, 0.16) * z;
  q *= 1.0 + 0.80*arc;
  float angle = (0.18 + 0.24*sin(0.82*t) + (0.56 + speak*0.32)*z) * (1.0 - 0.63*wave);
  q = mat2(cos(angle), sin(angle), -sin(angle), cos(angle)) * q;
  float band = (0.23 + 0.094*swell) * sin(phase + 2.1*arc);
  q.y -= 0.54*arc;
  q.y += mix(0.24*sin(q.x*3.6 - t*1.3), -0.46*band, wave) - energy*0.22 + ripple*0.85;

  vec2 drift = vec2(haze(q*1.45 - vec2(t*0.42, 0.7)), haze(q*1.15 + vec2(2.0, t*0.36)));
  vec2 flow = q + 0.62*drift;
  float vapor = haze(flow*1.7 - vec2(0.31*t, 0.0));
  float wisps = haze(flow*vec2(2.6, 6.4) + vapor*0.78 - t*0.16);
  float h = q.y - 0.54*wave*band + (0.44*drift.y + 0.36*vapor + (1.0-small)*0.092*wisps)*(1.0 - 0.30*wave);

  float shade = 0.26*vapor + 0.35*drift.x - 0.18*drift.y;
  float offset = p.x + 0.27 + shade;
  float beam = exp(-1.85*offset*offset);
  float cloud = h + 0.072*wisps*(1.0-small) + 0.10*drift.y;
  float height = p.y + 0.61*drift.y + 0.15*vapor;
  vec3 air = mix(tint, light, 0.49 + 0.41*beam);
  vec3 sky = mix(air, tint*0.54, smoothstep(0.06, 1.57, height)*(0.77 + 0.23*wave));
  float density = smoothstep(-0.15, 0.28 + 0.06*wave, cloud);
  float scatter = smoothstep(-0.41, 0.16, h)*(1.0 - smoothstep(0.12, 0.68, cloud));
  sky = mix(sky, mist, (0.22 + 0.69*beam - 0.08*wave + 0.09*small)*scatter);

  float wake = p.y + 0.25 - 0.23*sin(phase + 0.84 + 2.3*arc) + 0.26*vapor;
  float fold = mix(h + 0.34 + 0.37*drift.x - 0.14*flow.x, wake, 0.55*wave);
  float front = smoothstep(-0.32, 0.13, fold);
  vec3 base = mix(deep, tint*0.94, smoothstep(-0.95, 0.0, h - shade));
  base = mix(base, light, 0.52*front*smoothstep(-0.45, 0.21, h + shade + 0.16));
  vec3 col = mix(base, sky, density);
  col = mix(col, deep, 0.44*(1.0-front));
  float layer = 1.0 - smoothstep(0.0, 0.21, abs(fold + 0.07*vapor));
  col = mix(col, light, layer*(0.035 + 0.20*beam));

  vec3 keyDir = normalize(vec3(-0.50, 0.58, 0.64) + vec3(cursor*0.14, 0.0));
  float key = dot(vec3(p, z), keyDir);
  float fill = smoothstep(-0.12, 0.98, dot(p, vec2(0.76, -0.65)));
  float rim = arc*arc;
  float diffuse = smoothstep(-0.18, 0.88, key + 0.10*shade);
  col *= 0.23 + 0.85*diffuse;
  col = mix(col, mist, 0.18*smoothstep(0.62, 1.0, key + 0.11*shade));
  col += tint * fill * (0.17 + 0.65*arc);
  col = mix(col, light, rim*(0.2 + 0.46*fill + 0.52*smoothstep(-0.31, 0.65, key)));
  col = pow(max(col, vec3(0.001)), vec3(1.0 / max(0.01, intensity)));
  col += (grain(gl_FragCoord.xy) - 0.5) * 0.068 * (1.0-small);
  color = vec4(clamp(col, 0.0, 1.0) * coverage, coverage);
}`;

const VERTEX = `#version 300 es
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function createProgram(gl: WebGL2RenderingContext) {

    const program = gl.createProgram();

    const shaders = [
        [gl.VERTEX_SHADER, VERTEX],
        [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const;

    for (const [type, source] of shaders) {

        const shader = gl.createShader(type);

        if (!shader) return null;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
    }

    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {

        gl.deleteProgram(program);

        return null;
    }

    gl.useProgram(program);

    return program;
}

/** The channels of a `#rrggbb` color, from 0 to 1. */
const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);

export interface SignalOrbProps {
    state: OrbState;
    /** How loud it is, from 0 to 1. */
    level: MotionValue<number>;
    /** The deep and the bright color, as `#rrggbb`. */
    color: string;
    highlight: string;
    className?: string;
}

/** A sphere that glows while it listens, rolls a wave while it thinks and ripples with speech. Decoration only: say the state in words beside it. */
export function SignalOrb({ state, level, color, highlight, className }: SignalOrbProps) {

    const canvas = useRef<HTMLCanvasElement>(null);

    const settings = useRef({ state, color, highlight });

    const wake = useRef(() => {});

    useEffect(() => {

        settings.current = { state, color, highlight };
        wake.current();
    }, [state, color, highlight]);

    useEffect(() => {

        const element = canvas.current;

        const gl = element?.getContext('webgl2', { antialias: false, depth: false });

        if (!element || !gl) return;

        const reduced = matchMedia('(prefers-reduced-motion: reduce)');

        let program: WebGLProgram | null = null;

        let uniforms: Record<string, WebGLUniformLocation | null> = {};

        let visible = true;

        let frame = 0;

        let previous = 0;

        let time = 0;

        let speed = rates[settings.current.state];

        let energy = 0;

        // How much of each state shows, so one flows into the next.
        const share = { listening: 0, thinking: 0, speaking: 0 };

        const tint = channels(settings.current.color);

        const light = channels(settings.current.highlight);

        const paint = (now: number) => {

            frame = 0;

            if (!visible || !program) return;

            const { state: wanted, color: low, highlight: high } = settings.current;

            const still = reduced.matches;

            const seconds = previous ? Math.min(0.05, (now - previous) / 1000) : 0.016;

            const ease = still ? 1 : 1 - Math.exp(-seconds * 7.5);

            previous = now;
            speed += (rates[wanted] - speed) * ease;

            for (const name of ['listening', 'thinking', 'speaking'] as const) share[name] += (Number(wanted === name) - share[name]) * ease;

            for (const [current, target] of [
                [tint, channels(low)],
                [light, channels(high)],
            ] as const)
                for (const [index, value] of target.entries()) current[index]! += (value - current[index]!) * ease * 0.6;

            // The quiet glow of listening stays even in silence.
            energy = still ? 0.2 : Math.min(1, level.get() + share.listening * 0.08);

            if (!still) time += seconds * (speed + energy * 0.9);

            gl.uniform1f(uniforms.time!, time);
            gl.uniform1f(uniforms.intensity!, 1);
            gl.uniform2f(uniforms.cursor!, 0, 0);
            gl.uniform3f(uniforms.tint!, tint[0]!, tint[1]!, tint[2]!);
            gl.uniform3f(uniforms.light!, light[0]!, light[1]!, light[2]!);
            gl.uniform4f(uniforms.motion!, energy, share.listening, share.thinking, share.speaking);
            gl.drawArrays(gl.TRIANGLES, 0, 3);

            if (!still) frame = requestAnimationFrame(paint);
        };

        const run = () => {

            if (visible && program && !frame) frame = requestAnimationFrame(paint);
        };

        const stop = () => {

            cancelAnimationFrame(frame);
            frame = 0;
            previous = 0;
        };

        const resize = () => {

            if (!program || !element.clientWidth) return;

            const size = element.clientWidth;

            const pixels = Math.max(1, Math.min(600, Math.round(size * Math.min(devicePixelRatio, 2))));

            element.width = element.height = pixels;
            gl.viewport(0, 0, pixels, pixels);
            gl.uniform2f(uniforms.resolution!, pixels, size);
            run();
        };

        const start = () => {

            program = createProgram(gl);

            if (!program) return;
            uniforms = Object.fromEntries(['time', 'intensity', 'resolution', 'tint', 'light', 'cursor', 'motion'].map((name) => [name, gl.getUniformLocation(program!, name)]));
            resize();
            // The plain gradient behind it was only for browsers without WebGL.
            element.dataset.ready = '';
        };

        const lost = (event: Event) => {

            event.preventDefault();
            stop();
            program = null;
            delete element.dataset.ready;
        };

        const sizes = new ResizeObserver(resize);

        const sight = new IntersectionObserver((entries) => {

            visible = entries.at(-1)!.isIntersecting;

            if (visible) run();
            else stop();
        });

        start();
        wake.current = run;
        sizes.observe(element);
        sight.observe(element);
        reduced.addEventListener('change', run);
        element.addEventListener('webglcontextlost', lost);
        element.addEventListener('webglcontextrestored', start);

        return () => {

            wake.current = () => {};

            stop();
            sizes.disconnect();
            sight.disconnect();
            reduced.removeEventListener('change', run);
            element.removeEventListener('webglcontextlost', lost);
            element.removeEventListener('webglcontextrestored', start);

            if (program) gl.deleteProgram(program);
        };
    }, [level]);

    return (
        <canvas
            ref={canvas}
            aria-hidden
            style={{ '--low': color, '--high': highlight } as CSSProperties}
            className={cn('block aspect-square w-full bg-[radial-gradient(closest-side,var(--high)_13%,var(--low)_84%,transparent_85%)] data-[ready]:bg-none', className)}
        />
    );
}
