import { z } from 'zod';

import { apiFetch } from '@/shared/api/http';

export type ExportFormat = 'stl' | 'step';

// STEP rebuilds the design in the CAD sandbox, which allows itself 35 seconds.
const TIMEOUT_MS = 60000;

const ErrorZod = z.object({ error: z.string().min(1).max(300) });

class ExportError extends Error {}

async function failure(response: Response) {

    if (response.status === 401) return 'Sign in to export.';

    if (response.status === 404) return 'Build the design before exporting.';

    const body = ErrorZod.safeParse(await response.json().catch(() => null));

    return response.status === 400 && body.success ? body.data.error : 'Could not export the model.';
}

function filename(response: Response, format: ExportFormat) {

    const name = /filename="([A-Za-z0-9-]+\.(?:stl|step))"/.exec(response.headers.get('content-disposition') ?? '')?.[1];

    return name ?? 'design.' + format;
}

/** `iterationId` names a saved iteration; without it the current design is exported. */
export type ExportTarget = { experimentId: string; iterationId?: string };

/** Fetches a design as STL or STEP and hands it to the browser as a download. */
export async function downloadModel({ experimentId, iterationId }: ExportTarget, format: ExportFormat) {

    const query = new URLSearchParams({ experimentId, format, ...(iterationId ? { iterationId } : {}) });

    let response: Response;

    let blob: Blob;

    try {

        response = await apiFetch('/export?' + query.toString(), { signal: AbortSignal.timeout(TIMEOUT_MS) });

        if (!response.ok) throw new ExportError(await failure(response));

        blob = await response.blob();
    } catch (error) {

        throw error instanceof ExportError ? error : new ExportError('Could not reach the server. Try again.');
    }

    // A temporary link saves the file, so a failed request can still show its error in place.
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');

    link.href = url;
    link.download = filename(response, format);
    link.rel = 'noopener';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}
