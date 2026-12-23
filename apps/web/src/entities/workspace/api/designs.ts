import { z } from 'zod';

import { DesignIdInputZod, DesignRecordZod, type DesignCreateInput, type DesignRenameInput } from '@repo/types';

// Relative so node:test can load this module without the @/ alias.
import { apiFetch } from '../../../shared/api/http.ts';
import { sentenceOf } from '../../../shared/api/refusal.ts';

export type DesignErrorKind = 'invalid' | 'not-found' | 'busy' | 'unavailable';

export class DesignError extends Error {
    readonly kind: DesignErrorKind;

    constructor(kind: DesignErrorKind, message: string) {

        super(message);
        this.kind = kind;
    }
}

async function fail(response: Response): Promise<never> {

    const { status } = response;

    if (status === 404) throw new DesignError('not-found', 'This project does not exist or was removed.');

    if (status === 409) throw new DesignError('busy', 'The agent is working on this project. Wait until it finishes, then try again.');

    // Only the server knows which limit it was and what helps.
    if (status === 429) throw new DesignError('busy', (await sentenceOf(response)) ?? 'Too many requests. Wait a minute, then try again.');

    throw new DesignError('unavailable', 'Could not reach the server. Check your connection and try again.');
}

async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit) {

    let response: Response;

    try {

        response = await apiFetch('/trpc/' + path, { cache: 'no-store', ...init, signal: AbortSignal.timeout(15000) });
    } catch {

        throw new DesignError('unavailable', 'Could not reach the server. Check your connection and try again.');
    }

    if (!response.ok) await fail(response);

    return z.object({ result: z.object({ data: schema }) }).parse(await response.json()).result.data;
}

function query<T>(path: string, schema: z.ZodType<T>, input?: unknown) {

    return request(path + (input === undefined ? '' : '?input=' + encodeURIComponent(JSON.stringify(input))), schema);
}

function mutate<T>(path: string, schema: z.ZodType<T>, input: unknown) {

    return request(path, schema, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
}

export function listDesigns() {

    return query('design.list', z.array(DesignRecordZod));
}

export function getDesign(designId: string) {

    return query('design.get', DesignRecordZod, { designId });
}

export function createDesign(input: DesignCreateInput) {

    return mutate('design.create', DesignRecordZod, input);
}

export function renameDesign(input: DesignRenameInput) {

    return mutate('design.rename', DesignRecordZod, input);
}

/** Takes the design away for everyone. A design that is already gone counts as removed. */
export async function removeDesign(designId: string) {

    try {

        await mutate('design.remove', DesignIdInputZod, { designId });
    } catch (error) {

        if (!(error instanceof DesignError && error.kind === 'not-found')) throw error;
    }
}
