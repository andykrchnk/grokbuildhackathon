import { Color, DoubleSide, FrontSide, LineBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial, type Material, type Texture } from 'three';

import { patchSurface } from './surface-shader.ts';
import { createTextures } from './textures.ts';

import type { Look } from './look.ts';

/** The selection blue of the workspace, on faces and on edges. */
const ACCENT = '#3d7dff';

export type Emphasis = 'none' | 'selected';

export interface Surfaces {
    face: (look: Look, emphasis: Emphasis) => MeshStandardMaterial;
    edge: (look: Look, emphasis: Emphasis) => LineBasicMaterial;
    /** Tells the patterns how tall the view is, in CSS pixels. */
    resize: (pixels: number) => void;
    /** Frees materials no part has used since the last call. Shaders stay compiled. */
    sweep: () => void;
    dispose: () => void;
}

// Enough for every part of the largest model to differ, plus the looks tried in the picker.
const KEEP = 320;

function luminance(color: Color) {

    return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
}

/** Edges are a darker shade of the part, or a lighter one where the part is nearly black. */
function edgeColor(look: Look) {

    const color = new Color(look.color);

    const dark = luminance(color) < 0.045;

    return dark ? color.lerp(new Color('#aeb4bd'), 0.42) : color.multiplyScalar(0.22);
}

/** Fades the edges of parts that cover only a few pixels, so a crowded model does not turn black. */
function patchEdge(material: LineBasicMaterial, pixels: { value: number }) {

    material.onBeforeCompile = (shader) => {

        shader.uniforms.uPixels = pixels;
        shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float reach;\nuniform float uPixels;\nvarying float vShown;').replace(
            '#include <project_vertex>',
            `#include <project_vertex>
            float size = reach * length(modelMatrix[0].xyz) * projectionMatrix[1][1] * uPixels / max(-mvPosition.z, 0.001);
            vShown = smoothstep(14.0, 60.0, size);`,
        );
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nvarying float vShown;')
            .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vShown;');
    };

    material.customProgramCacheKey = () => 'cad-edge';
}

/**
 * Turns looks into materials and shares them: parts that look alike use one material, and
 * looks with the same pattern use one shader however their colors differ. `simple` drops the
 * second reflection layer of coated and brushed surfaces, for phones.
 */
export function createSurfaces({ simple }: { simple: boolean }): Surfaces {

    let textures: { noise: Texture; relief: Texture } | undefined;

    const pixels = { value: 900 };

    const materials = new Map<string, { material: Material; used: number }>();

    let round = 0;

    function shared<T extends Material>(key: string, create: () => T) {

        let entry = materials.get(key);

        if (!entry) {

            entry = { material: create(), used: round };
            materials.set(key, entry);
        }

        entry.used = round;

        return entry.material as T;
    }

    function createFace(look: Look, emphasis: Emphasis) {

        const { pattern, relief, opacity } = look;

        const clear = opacity < 1;

        const layered = !simple && (look.clearcoat > 0 || look.anisotropy > 0);

        const material = layered
            ? new MeshPhysicalMaterial({ clearcoat: look.clearcoat, clearcoatRoughness: look.clearcoatRoughness, anisotropy: look.anisotropy })
            : new MeshStandardMaterial();

        material.color.set(look.color);

        // Metal shows only what it reflects, and a studio is darker than white. Lifted, it
        // comes out in the color that was chosen for it.
        if (look.metalness > 0.5) {

            const { r, g, b } = material.color;

            material.color.multiplyScalar(Math.min(1.7, 0.96 / Math.max(r, g, b, 0.01)));
        }

        material.metalness = look.metalness;
        // Without its coat a surface keeps some of the coat's shine.
        material.roughness = simple && look.clearcoat ? look.roughness * 0.6 + look.clearcoatRoughness * 0.4 : look.roughness;
        material.opacity = opacity;
        material.transparent = clear;
        material.depthWrite = !clear;
        material.side = clear ? DoubleSide : FrontSide;
        // Leaves room for the edges drawn exactly on the surface.
        material.polygonOffset = true;
        material.polygonOffsetFactor = 1;
        material.polygonOffsetUnits = 1;

        if (emphasis === 'selected') {

            material.emissive.set(ACCENT);
            material.emissiveIntensity = 0.45;
        }

        material.onBeforeCompile = (shader) => {

            if (pattern !== 'plain') {

                textures ??= createTextures();
                shader.uniforms.uNoise = { value: textures.noise };
                shader.uniforms.uRelief = { value: textures.relief };
                shader.uniforms.uDepth = { value: relief };
                shader.uniforms.uPixels = pixels;
            }

            patchSurface(shader, pattern, clear);
        };

        material.customProgramCacheKey = () => ['cad', pattern, clear].join(':');

        return material;
    }

    return {
        face: (look, emphasis) => shared(['face', emphasis, ...Object.values(look)].join('|'), () => createFace(look, emphasis)),
        edge: (look, emphasis) =>
            shared(['edge', emphasis, look.color, look.opacity].join('|'), () => {

                const material = new LineBasicMaterial({ transparent: true, depthWrite: false });

                if (emphasis === 'selected') material.color.set(ACCENT);
                else material.color.copy(edgeColor(look));
                material.opacity = emphasis === 'selected' ? 1 : 0.62;

                // A selected part keeps its outline at any size.
                if (emphasis === 'none') patchEdge(material, pixels);

                return material;
            }),
        resize: (value) => {

            pixels.value = Math.max(1, value);
        },
        sweep: () => {

            if (materials.size > KEEP) {

                for (const [key, { material, used }] of materials) {

                    if (used === round) continue;
                    material.dispose();
                    materials.delete(key);
                }
            }

            round++;
        },
        dispose: () => {

            for (const { material } of materials.values()) material.dispose();
            materials.clear();
            textures?.noise.dispose();
            textures?.relief.dispose();
            textures = undefined;
        },
    };
}
