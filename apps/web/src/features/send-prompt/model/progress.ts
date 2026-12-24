import type { ExperimentEvent } from '@repo/types';

export type Review = { requestId: string; iterationId?: string; png: string; findings: string; observing: boolean };
export type RunProgress = {
    review?: Review;
    stage?: string;
    attempt?: string;
    checksReady?: boolean;
    /** The checks of the run in words. They change when the user changes a target. */
    checks?: string;
    preview?: boolean;
};

/** Follows a run from its events: which stage it is in and what its reviewer is looking at. */
export function advanceProgress(progress: RunProgress, event: ExperimentEvent): RunProgress {

    if (event.type === 'agent.review')
        return { ...progress, stage: 'Reviewing', review: { requestId: event.eventId, iterationId: event.iterationId, png: event.png, findings: '', observing: false } };

    if (progress.review) {

        if (event.type === 'agent.progress' && event.message.startsWith('Reviewing the simulated motion')) return { ...progress, review: { ...progress.review, observing: true } };

        if (event.type === 'agent.message' && progress.review.observing) return { ...progress, review: { ...progress.review, findings: progress.review.findings + event.message } };

        if (
            event.type === 'agent.preview' ||
            event.type === 'agent.building' ||
            event.type === 'agent.failed' ||
            event.type === 'agent.cancelled' ||
            (event.type === 'agent.progress' && /^(Unverified visual|Requesting|Attempt |Repairing)/.test(event.message))
        )
            progress = { ...progress, review: undefined };
    }

    switch (event.type) {
        case 'agent.progress': {

            const attempt = event.message.match(/^Attempt (\d+ of \d+)/)?.[1];

            if (attempt) return { ...progress, attempt, checksReady: true, stage: attempt.startsWith('1 ') ? 'Designing' : 'Revising' };

            const checks = event.message.match(/^(?:Frozen checks|Checks for this design) · (.+)/)?.[1];

            if (checks) return { ...progress, checksReady: true, checks, stage: 'Designing' };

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
            return { ...progress, preview: true, stage: 'Building' };
        case 'simulation.started':
        case 'agent.motion':
            return progress.stage === 'Simulating' ? progress : { ...progress, stage: 'Simulating' };
        case 'simulation.completed':
            return { ...progress, stage: 'Evaluating' };
        default:
            return progress;
    }
}
