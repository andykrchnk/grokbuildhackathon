import { z } from 'zod';

import { $$harness, type DesignSandbox } from '@repo/harness';
import { DesignFormatError, IdentifierZod } from '@repo/types';

import { locate, type Storage } from './locate.ts';

const ExportQueryZod = z.object({ experimentId: IdentifierZod, iterationId: IdentifierZod.optional(), format: z.enum(['stl', 'step']) });

function missing(error: unknown) {

    return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}

/** GET /export?experimentId=<id>&format=stl|step[&iterationId=<id>]: the current design, or a saved iteration, as a file download. The caller checks the session. */
export async function exportResponse(request: Request, { sandbox, ...storage }: Storage & { sandbox?: DesignSandbox }) {

    if (request.method !== 'GET') return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { allow: 'GET' } });

    const { searchParams } = new URL(request.url);

    const query = ExportQueryZod.safeParse({
        experimentId: searchParams.get('experimentId'),
        iterationId: searchParams.get('iterationId') ?? undefined,
        format: searchParams.get('format'),
    });

    if (!query.success) return Response.json({ error: 'Expected an experimentId and format stl or step' }, { status: 400 });

    const { experimentId, iterationId, format } = query.data;

    try {

        const { filename, mediaType, bytes } = await $$harness.exportDesign(
            { ...(await locate(storage, experimentId)), iterationId, runtime: null },
            format,
            sandbox,
            request.signal,
        );

        return new Response(bytes, {
            headers: { 'content-type': mediaType, 'content-length': String(bytes.byteLength), 'content-disposition': `attachment; filename="${filename}"` },
        });
    } catch (error) {

        if (error instanceof DesignFormatError) return Response.json({ error: error.message }, { status: 400 });

        if (missing(error)) return Response.json({ error: 'No saved design to export. Build the design first.' }, { status: 404 });

        return Response.json({ error: 'Export failed' }, { status: 500 });
    }
}
