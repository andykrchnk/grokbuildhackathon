import type { ExperimentEvent } from '@repo/types';
import type { Part } from '@/entities/assembly';

// Relative so node:test can load this module without the @/ alias.
import { useAssembly } from '../../../entities/assembly/model/drive.ts';
import { focusCamera } from '../../control-camera/model/camera.ts';
import { playback } from '../../../entities/simulation/model/playback.ts';

export type DesignCommand = { type: 'viewport.focus'; partId: Part | null };

export type DesignResult = {
    source: 'live';
    iterationIndex: number;
    title: string;
    name: string;
    summary: string;
    artifact?: string;
    recording?: string;
    command: DesignCommand;
};

/** The result card for a stored run that produced iteration `index`. */
export function resultForIteration(index: number): DesignResult {

    return {
        source: 'live',
        iterationIndex: index,
        title: 'Iteration ' + String(index + 1).padStart(2, '0'),
        name: 'Design revision',
        summary: '',
        command: { type: 'viewport.focus', partId: null },
    };
}

/** Rewinds the simulation and brings the result's part into view. */
export function rewindTo(result: DesignResult) {

    playback.reset();
    focusCamera(result.command.partId);
}

export function noteEngineering(event: ExperimentEvent, current: DesignResult, seenIterations: number) {

    if (event.type === 'iteration.created') {

        return {
            seenIterations: seenIterations + 1,
            result: { ...current, ...resultForIteration(seenIterations), command: current.command },
        };
    }

    if (event.type === 'agent.progress' && event.iteration) {

        const [, name, ...values] = event.message.split(' · ');

        return { seenIterations, result: { ...current, name: name ?? current.name, summary: values.join(' · ') } };
    }

    if (event.type === 'artifact.created') {

        return { seenIterations, result: { ...current, source: 'live' as const, artifact: event.artifact.id + ' · ' + event.artifact.mediaType } };
    }

    if (event.type === 'simulation.completed') {

        return { seenIterations, result: { ...current, source: 'live' as const, recording: event.frameCount + ' frames' } };
    }

    if (event.type === 'viewport.focus') {

        return { seenIterations, result: { ...current, command: { type: 'viewport.focus' as const, partId: event.partId } } };
    }
}

/** Applies the agent's live viewport effects: simulated motion and the parts it points at. */
export function applyViewport(event: ExperimentEvent) {

    switch (event.type) {
        case 'agent.motion':
            playback.live({ time: event.time, transforms: event.transforms });
            break;
        case 'agent.preview':
        case 'agent.completed':
        case 'agent.failed':
        case 'agent.cancelled':
            playback.live(null);
            break;
        case 'viewport.highlight':
            useAssembly.getState().select(event.partIds[0] ?? null);

            if (!event.partIds.length) focusCamera(null);
            break;
        case 'viewport.focus':
            useAssembly.getState().select(event.partId);
            focusCamera(event.partId);
            break;
    }
}
