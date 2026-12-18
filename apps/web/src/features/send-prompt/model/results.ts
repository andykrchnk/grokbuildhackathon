import type { ExperimentEvent } from '@repo/types';
import type { Part } from '@/entities/assembly';

import { focusCamera } from '../../control-camera/model/camera.ts';
import { playback } from '../../../entities/simulation/model/playback.ts';

export type DesignCommand = { type: 'viewport.focus'; partId: Part | null };

export type DesignResult = {
    revision?: string;
    title: string;
    name: string;
    summary: string;
    artifact?: string;
    recording?: string;
    command: DesignCommand;
};

export function openDesignResult(result: DesignResult) {

    playback.reset();
    focusCamera(result.command.partId);
}

export function noteEngineering(
    event: ExperimentEvent,
    current: DesignResult = { title: 'Design', name: 'Current design', summary: '', command: { type: 'viewport.focus', partId: null } },
): DesignResult | undefined {

    if (event.type === 'iteration.created') return { ...current, title: 'Iteration', name: event.iterationId };

    if (event.type === 'artifact.created') return { ...current, artifact: event.artifact.id + ' · ' + event.artifact.mediaType };

    if (event.type === 'simulation.completed') return { ...current, recording: event.frameCount + ' frames' };

    if (event.type === 'viewport.focus') return { ...current, command: { type: 'viewport.focus', partId: event.partId } };
}
