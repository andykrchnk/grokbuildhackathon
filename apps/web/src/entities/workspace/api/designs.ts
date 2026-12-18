import { z } from 'zod';

import { DesignIdInputZod, DesignRecordZod, type DesignCreateInput } from '@repo/types';
import { apiFetch } from '@/shared/api/http';

export type DesignErrorKind = 'invalid' | 'not-found' | 'unavailable';

export class DesignError extends Error {
    constructor(
        readonly kind: DesignErrorKind,
        message: string,
    ) {

        super(message);
    }
}

function fail(status: number): never {

    if (status === 404) throw new DesignError('not-found', 'This design does not exist or was removed.');

    throw new DesignError('unavailable', 'Could not reach the server. Check your connection and try again.');
}

async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit) {

    let response: Response;

    try {

        response = await apiFetch('/trpc/' + path, { cache: 'no-store', ...init, signal: AbortSignal.timeout(15000) });
    } catch {

        throw new DesignError('unavailable', 'Could not reach the server. Check your connection and try again.');
    }

    if (!response.ok) fail(response.status);

    return z.object({ result: z.object({ data: schema }) }).parse(await response.json()).result.data;
}

function query<T>(path: string, schema: z.ZodType<T>, input?: unknown) {

    return request(path + (input === undefined ? '' : '?input=' + encodeURIComponent(JSON.stringify(input))), schema);
}

export function listDesigns() {

    return query('design.list', z.array(DesignRecordZod));
}

export function getDesign(designId: string) {

    return query('design.get', DesignRecordZod, { designId });
}

export function createDesign(input: DesignCreateInput) {

    return request('design.create', DesignRecordZod, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: input.name }),
    });
}

export function deleteDesign(designId: string) {

    return request('design.delete', DesignIdInputZod, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ designId }) });
}
