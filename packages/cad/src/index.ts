import { NotImplementedError, type CompiledDesign, type Collider } from '@repo/types';

import { validateSource } from './source.ts';
import { initialize, compileDesign, generateMesh } from './runtime.ts';

export type { CadRuntime } from './runtime.ts';
export interface CadShape {
    readonly handle: unique symbol;
}
export interface DesignInspection {
    partIds: string[];
    jointIds: string[];
    warnings: string[];
}

function inspectDesign(design: CompiledDesign): DesignInspection {

    throw new NotImplementedError('Design inspection');
}

function generateCollider(shape: CadShape): Collider {

    throw new NotImplementedError('Collider generation');
}

function toSTEP(shape: CadShape): Uint8Array {

    throw new NotImplementedError('STEP export');
}

function toSTL(shape: CadShape): Uint8Array {

    throw new NotImplementedError('STL export');
}

export const $$cad = { initialize, validateSource, compileDesign, inspectDesign } as const;
export const $$geometry = { generateMesh, generateCollider } as const;
export const $$cadExport = { toSTEP, toSTL } as const;
