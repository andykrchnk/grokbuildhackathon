import { NotImplementedError, type Artifact } from '@repo/types';

import type { Workspace } from './experiment.ts';

async function save(workspace: Workspace, metadata: Artifact, bytes: Uint8Array): Promise<Artifact> {

    throw new NotImplementedError('Artifact storage');
}

async function get(workspace: Workspace, artifactId: string): Promise<Artifact> {

    throw new NotImplementedError('Artifact lookup');
}

async function list(workspace: Workspace, iterationId: string): Promise<Artifact[]> {

    throw new NotImplementedError('Artifact listing');
}

export const $$artifact = { save, get, list } as const;
