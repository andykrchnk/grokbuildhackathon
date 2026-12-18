import {
    NotImplementedError,
    type CompiledDesign,
    type SimulationResult,
    type EvaluationResult,
    type Artifact,
    type Iteration,
    type SimulationConfig,
    type DesignSource,
} from '@repo/types';
import { $$cad, type DesignInspection } from '@repo/cad';
import type { WorldConfig } from '@repo/physics';
import type { $$evaluation } from '@repo/evaluation';

import { $$experiment, type Workspace } from './experiment.ts';

// Only serializable inputs cross this boundary. Never import design files into the host.
export interface DesignSandbox {
    prewarm?(signal: AbortSignal): void;
    compile(source: DesignSource, signal?: AbortSignal): Promise<CompiledDesign>;
}
export interface EngineeringRuntime {
    sandbox: DesignSandbox;
    physics: WorldConfig['runtime'];
    evaluation: typeof $$evaluation;
}
export interface HarnessContext extends Workspace {
    runtime: EngineeringRuntime | null;
}
export type ExportFormat = 'step' | 'stl';
function createSandbox(): DesignSandbox {

    const runtime = $$cad.initialize();

    return { prewarm: runtime.prewarm, compile: (source, signal) => $$cad.compileDesign(runtime, source, signal) };
}

async function build(context: HarnessContext, sandbox = context.runtime?.sandbox): Promise<CompiledDesign> {

    if (!sandbox) throw new NotImplementedError('Design build');

    return sandbox.compile(await $$experiment.readSource(context));
}

async function inspect(context: HarnessContext): Promise<DesignInspection> {

    throw new NotImplementedError('Design inspection');
}

async function simulate(context: HarnessContext, config: SimulationConfig): Promise<SimulationResult> {

    throw new NotImplementedError('Design simulation');
}

// The trusted harness loads criteria from the experiment, never from CLI arguments.
async function evaluate(context: HarnessContext, iterationId: string): Promise<EvaluationResult> {

    throw new NotImplementedError('Iteration evaluation');
}

async function runIteration(context: HarnessContext, config: SimulationConfig): Promise<Iteration> {

    throw new NotImplementedError('Engineering iteration orchestration');
}

async function exportDesign(context: HarnessContext, format: ExportFormat): Promise<Artifact> {

    throw new NotImplementedError('Design export');
}

export const $$harness = { createSandbox, build, inspect, simulate, evaluate, runIteration, exportDesign } as const;
