import type { ExperimentEvent } from '@repo/types';

export type RunProgress = {
    stage?: string;
    attempt?: string;
    checksReady?: boolean;
    preview?: boolean;
};

export function advanceProgress(progress: RunProgress, event: ExperimentEvent): RunProgress {

    switch (event.type) {
        case 'agent.progress': {

            const attempt = event.message.match(/^Attempt (\d+ of \d+)/)?.[1];

            if (attempt) return { ...progress, attempt, checksReady: true, stage: attempt.startsWith('1 ') ? 'Designing' : 'Revising' };

            if (event.message.startsWith('Frozen checks')) return { ...progress, checksReady: true, stage: 'Designing' };

            if (event.message.startsWith('Generating independent')) return { ...progress, stage: 'Planning tests' };

            if (event.iteration) return { ...progress, checksReady: true, stage: 'Evaluated' };

            if (/^(Reviewing|Inspecting|Rendering)/.test(event.message)) return { ...progress, stage: 'Reviewing' };

            if (/^(Checking clearance|Requesting|Repairing)/.test(event.message)) return { ...progress, stage: 'Revising' };

            return progress;
        }

        case 'agent.sketch':
            return { ...progress, preview: true, stage: 'Sketching' };
        case 'agent.building':
            return { ...progress, stage: 'Building' };
        case 'agent.preview':
            return { ...progress, preview: true, stage: event.requestId ? 'Reviewing' : 'Building' };
        case 'simulation.started':
        case 'agent.motion':
            return progress.stage === 'Simulating' ? progress : { ...progress, stage: 'Simulating' };
        case 'simulation.completed':
            return { ...progress, stage: 'Evaluating' };
        default:
            return progress;
    }
}
