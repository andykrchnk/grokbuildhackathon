import { ViewportCommandZod, type Transform, type ViewportCommand, type Artifact } from '@repo/types';

export interface Viewport {
    experimentId: string;
    send: (command: ViewportCommand) => Promise<void>;
    capture?: (command: Extract<ViewportCommand, { type: 'viewport.screenshot.requested' }>) => Promise<Artifact>;
}
function envelope({ experimentId }: Viewport) {

    return { experimentId, timestamp: new Date().toISOString(), eventId: crypto.randomUUID() };
}

function focus(viewport: Viewport, partId: string) {

    return viewport.send(ViewportCommandZod.parse({ ...envelope(viewport), type: 'viewport.focus', partId }));
}

function highlight(viewport: Viewport, partIds: string[]) {

    return viewport.send(ViewportCommandZod.parse({ ...envelope(viewport), type: 'viewport.highlight', partIds }));
}

function setCamera(viewport: Viewport, camera: Transform) {

    return viewport.send(ViewportCommandZod.parse({ ...envelope(viewport), type: 'viewport.camera', camera }));
}

async function captureScreenshot(viewport: Viewport): Promise<{ type: 'unavailable' } | { type: 'captured'; artifact: Artifact }> {

    if (!viewport.capture) return { type: 'unavailable' };

    const artifact = await viewport.capture({ ...envelope(viewport), type: 'viewport.screenshot.requested', requestId: crypto.randomUUID() });

    if (artifact.experimentId !== viewport.experimentId) throw new Error('Screenshot belongs to another experiment');

    return { type: 'captured', artifact };
}

export const $$viewport = { focus, highlight, setCamera, captureScreenshot } as const;
