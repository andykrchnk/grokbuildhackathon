import { NotImplementedError, type CompiledDesign, type MeshData, type Collider, type DesignSource } from '@repo/types';

import { validateSource } from './source.ts';

export interface CadRuntime {
    readonly handle: unique symbol;
}
export interface CadShape {
    readonly handle: unique symbol;
}
export interface DesignInspection {
    partIds: string[];
    jointIds: string[];
    warnings: string[];
}

async function initialize(): Promise<CadRuntime> {

    throw new NotImplementedError('CAD runtime initialization');
}

async function compileDesign(runtime: CadRuntime, source: DesignSource): Promise<CompiledDesign> {

    throw new NotImplementedError('Sandboxed design compilation');
}

function inspectDesign(design: CompiledDesign): DesignInspection {

    throw new NotImplementedError('Design inspection');
}

function generateMesh(shape: CadShape): MeshData {

    throw new NotImplementedError('Mesh generation');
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
