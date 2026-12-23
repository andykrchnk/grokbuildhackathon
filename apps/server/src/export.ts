import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { $$harness, type DesignSandbox } from '@repo/harness';
import { DesignFormatError, IdentifierZod } from '@repo/types';

import { assertReach, type Caller } from './access.ts';
import { isMissing, locate } from './locate.ts';

import type { Places } from './places.ts';

const ExportQueryZod = z.object({ experimentId: IdentifierZod, iterationId: IdentifierZod.optional(), format: z.enum(['stl', 'step']) });

export interface ExportOptions extends Caller {
    sandbox?: DesignSandbox;
    places: Places;
}

/** GET /export?experimentId=<id>&format=stl|step[&iterationId=<id>]: the current design, or a saved iteration, as a file download. The HTTP handler checks the session. */
export async function exportResponse(request: Request, { sandbox, places, ...caller }: ExportOptions) {

    if (request.method !== 'GET') return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { allow: 'GET' } });

    const { searchParams } = new URL(request.url);

    const query = ExportQueryZod.safeParse({
        experimentId: searchParams.get('experimentId'),
        iterationId: searchParams.get('iterationId') ?? undefined,
        format: searchParams.get('format'),
    });

    if (!query.success) return Response.json({ error: 'Expected an experimentId and format stl or step' }, { status: 400 });

    const { experimentId, iterationId, format } = query.data;

    const held: (() => void)[] = [];

    try {

        held.push(places.enter(caller.workspace));
        places.countRequest(caller.workspace);

        await assertReach(caller, { experimentId });
        held.push(await places.takeSoon(caller.workspace, 'export', request.signal));

        const { filename, mediaType, bytes } = await $$harness.exportDesign(
            { ...(await locate(caller, experimentId)), iterationId, runtime: null },
            format,
            sandbox,
            request.signal,
        );

        return new Response(bytes, {
            headers: { 'content-type': mediaType, 'content-length': String(bytes.byteLength), 'content-disposition': `attachment; filename="${filename}"` },
        });
    } catch (error) {

        if (error instanceof TRPCError && error.code === 'TOO_MANY_REQUESTS') return Response.json({ error: error.message }, { status: 429 });

        if (error instanceof DesignFormatError) return Response.json({ error: error.message }, { status: 400 });

        // The same words for a design that does not exist, is somebody else's or was not built yet.
        if (isMissing(error) || (error instanceof TRPCError && error.code === 'NOT_FOUND'))
            return Response.json({ error: 'No saved design to export. Build the design first.' }, { status: 404 });

        return Response.json({ error: 'Export failed' }, { status: 500 });
    } finally {

        for (const leave of held) leave();
    }
}
