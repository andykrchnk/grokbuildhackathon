import type { ExperimentEvent } from '@repo/types';
import type { Part } from '@/entities/assembly';

// Relative so node:test can load this module without the @/ alias.
import { focusCamera } from '../../control-camera/model/camera.ts';
import { iterations, playback } from '../../../entities/simulation/model/playback.ts';

export type DesignCommand = { type: 'viewport.focus'; partId: Part | null };

export type DesignResult = {
    source: 'mock' | 'live';
    iterationIndex: number;
    title: string;
    name: string;
    summary: string;
    artifact?: string;
    recording?: string;
    command: DesignCommand;
};

const mockIteration = iterations[1] ?? iterations[0];

export const mockDesignResult: DesignResult = {
    source: 'mock',
    iterationIndex: 1,
    title: mockIteration?.label ?? 'Iteration 02',
    name: mockIteration?.name ?? 'Design revision',
    summary: mockIteration?.summary ?? 'Mock design result.',
    artifact: 'preview.mp4 · video/mp4 · mock artifact',
    recording: '10 s mock recording',
    command: { type: 'viewport.focus', partId: null },
};

/** The result card for a stored run that produced iteration `index`. */
export function resultForIteration(index: number): DesignResult {

    const iterationIndex = Math.min(iterations.length - 1, Math.max(0, index));

    const iteration = iterations[iterationIndex];

    return {
        source: 'live',
        iterationIndex,
        title: iteration?.label ?? 'Iteration ' + String(index + 1).padStart(2, '0'),
        name: iteration?.name ?? 'Design revision',
        summary: iteration?.summary ?? '',
        command: { type: 'viewport.focus', partId: null },
    };
}

export function openDesignResult(result: DesignResult) {

    playback.load(Math.min(iterations.length - 1, Math.max(0, result.iterationIndex)));
    focusCamera(result.command.partId);
}

export function noteEngineering(event: ExperimentEvent, current: DesignResult, seenIterations: number) {

    if (event.type === 'iteration.created') {

        const iterationIndex = Math.min(iterations.length - 1, seenIterations);

        const iteration = iterations[iterationIndex];

        playback.load(iterationIndex);

        return {
            seenIterations: seenIterations + 1,
            result: {
                ...current,
                source: 'live' as const,
                iterationIndex,
                title: iteration?.label ?? event.iterationId,
                name: iteration?.name ?? event.iterationId,
                summary: iteration?.summary ?? current.summary,
            },
        };
    }

    if (event.type === 'artifact.created') {

        return { seenIterations, result: { ...current, source: 'live' as const, artifact: event.artifact.id + ' · ' + event.artifact.mediaType } };
    }

    if (event.type === 'simulation.completed') {

        return { seenIterations, result: { ...current, source: 'live' as const, recording: event.frameCount + ' frames' } };
    }

    if (event.type === 'viewport.focus') {

        return { seenIterations, result: { ...current, command: { type: 'viewport.focus' as const, partId: event.partId as Part } } };
    }
}
