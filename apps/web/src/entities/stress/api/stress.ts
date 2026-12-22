import { z } from 'zod';

import { StressReportZod, type StressReport, type StressRun, StressRunZod, type StressSetup, StressSetupZod, type StressTest } from '@repo/types';

import { apiFetch } from '../../../shared/api/http.ts';

/** Longer than the server allows itself for one test. */
const PATIENCE = 130_000;

/** Something the person can change about the test, in the words of the server. */
export class StressInputError extends Error {}

async function readError(response: Response) {

    if (response.status !== 400) return new Error('Could not reach the stress test. Try again.');

    const { error } = z
        .object({ error: z.object({ message: z.string() }) })
        .catch({ error: { message: '' } })
        .parse(await response.json().catch(() => undefined));

    // A rejected shape comes as a list of schema issues, which says nothing to a person.
    return new StressInputError(error.message && !error.message.startsWith('[') ? error.message : 'Some values of this test cannot be used. Check the loads and holds.');
}

const within = (time: number, signal?: AbortSignal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(time)]) : AbortSignal.timeout(time));

async function call<T extends z.ZodType>(
    name: string,
    input: object,
    schema: T,
    { signal, write = false, time = 20_000 }: { signal?: AbortSignal; write?: boolean; time?: number } = {},
) {

    const path = '/trpc/stress.' + name;

    const response = write
        ? await apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input), signal: within(time, signal) })
        : await apiFetch(path + '?input=' + encodeURIComponent(JSON.stringify(input)), { cache: 'no-store', signal: within(time, signal) });

    if (!response.ok) throw await readError(response);

    const { result } = z.object({ result: z.object({ data: z.unknown() }) }).parse(await response.json());

    return schema.parse(result.data);
}

/** Saved tests of a design, oldest first. */
export function listStressTests(experimentId: string, signal?: AbortSignal): Promise<StressReport[]> {

    return call('list', { experimentId }, z.array(StressReportZod), { signal });
}

/** A first test for a part, from how it is joined to the others. */
export function suggestStressTest(experimentId: string, partId: string, signal?: AbortSignal): Promise<StressSetup> {

    return call('suggest', { experimentId, partId }, StressSetupZod, { signal });
}

/** Calculates a test and saves it, in place of the one with the same ID. Takes seconds. */
export function runStressTest(experimentId: string, test: StressTest, signal?: AbortSignal): Promise<StressRun> {

    return call('run', { experimentId, test }, StressRunZod, { signal, write: true, time: PATIENCE });
}

/** A saved test with its picture. Seconds as well when the server no longer remembers the picture. */
export function openStressTest(experimentId: string, id: string, signal?: AbortSignal): Promise<StressRun> {

    return call('open', { experimentId, id }, StressRunZod, { signal, time: PATIENCE });
}

export function removeStressTest(experimentId: string, id: string): Promise<{ id: string }> {

    return call('remove', { experimentId, id }, z.object({ id: z.string() }), { write: true });
}
