import { NotImplementedError, type Objectives, type Metrics, type SimulationResult, type Iteration, type EvaluationResult } from '@repo/types';

function calculate(result: SimulationResult): Metrics {

    throw new NotImplementedError('Metric calculation');
}

function evaluate(result: SimulationResult, objectives: Objectives): EvaluationResult {

    throw new NotImplementedError('Objective evaluation');
}

function compareIterations(previous: Iteration, current: Iteration): { changes: Metrics; outcome: 'improved' | 'unchanged' | 'regressed' } {

    throw new NotImplementedError('Iteration comparison');
}

export const $$evaluation = { evaluate, compareIterations } as const;
export const $$metrics = { calculate } as const;
