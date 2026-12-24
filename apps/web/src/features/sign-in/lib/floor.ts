import { Color, Group, Mesh, PlaneGeometry, ShaderMaterial, ShadowMaterial } from 'three';

const SIZE = 60;

/** Where the floor is brightest. It ends sooner on the left, where the text stands. */
export const LIT = 'vec2(1.3, 0.4)';

/** The lines of the workspace: a fine one every half unit and a stronger one every five of them. */
export const SECTION = 2.5;

const looks = {
    dark: { cell: '#353941', section: '#555b65', shadow: 0.62 },
    light: { cell: '#bfc4ce', section: '#959ca8', shadow: 0.2 },
};

const vertex = /* glsl */ `
varying vec2 vSpot;
void main() {
    vSpot = (modelMatrix * vec4(position, 1.0)).xz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// Lines keep a width of one pixel at any distance, and where they would stand closer than that they turn into an even tint.
const lines = /* glsl */ `
uniform vec2 uShift;
uniform float uReach;
uniform vec3 uCell;
uniform vec3 uSection;
varying vec2 vSpot;
float grid(float size) {
    vec2 spot = (vSpot + uShift) / size;
    vec2 pixel = max(fwidth(spot), 1e-5);
    vec2 near = abs(fract(spot - 0.5) - 0.5) / pixel;
    vec2 line = (1.0 - min(near, 1.0)) * (1.0 - smoothstep(0.25, 0.7, pixel));
    return max(line.x, line.y);
}
void main() {
    float away = length(vSpot - ${LIT}) / uReach;
    float shown = pow(1.0 - smoothstep(0.12, 1.0, away), 1.4);
    float section = grid(${SECTION.toFixed(1)});
    float strength = max(section, grid(0.5) * 0.7) * shown;
    if (strength < 0.003) discard;
    gl_FragColor = vec4(mix(uCell, uSection, section), strength);
    #include <colorspace_fragment>
}`;

/** The ground that every machine stands on: a grid that ends in the dark, and the shadow on it. */
export function createFloor() {

    const plane = new PlaneGeometry(SIZE, SIZE).rotateX(-Math.PI / 2);

    const uniforms = { uShift: { value: [0, 0] }, uReach: { value: 6.6 }, uCell: { value: new Color() }, uSection: { value: new Color() } };

    const grid = new ShaderMaterial({ uniforms, vertexShader: vertex, fragmentShader: lines, transparent: true, depthWrite: false });

    const shadow = new ShadowMaterial({ transparent: true, depthWrite: false });

    const ground = new Mesh(plane, shadow);

    const pattern = new Mesh(plane, grid);

    ground.receiveShadow = true;
    // Both lie in one plane, so the order decides and not the depth: the shadow falls on the lines.
    pattern.renderOrder = -2;
    ground.renderOrder = -1;
    pattern.position.y = -0.004;
    ground.position.y = -0.004;

    const group = new Group();

    group.add(pattern, ground);

    return {
        group,
        /** Moves the ground under the machine, so a machine that drives stays in the picture. */
        move: (x: number, y: number) => {

            uniforms.uShift.value = [x, 0];
            group.position.y = -y;
        },
        setDark: (dark: boolean) => {

            const look = looks[dark ? 'dark' : 'light'];

            uniforms.uCell.value.set(look.cell);
            uniforms.uSection.value.set(look.section);
            shadow.opacity = look.shadow;
        },
        dispose: () => {

            plane.dispose();
            grid.dispose();
            shadow.dispose();
        },
    };
}
