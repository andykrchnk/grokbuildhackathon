import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'bun:test';

import { $$claude, claudeModels } from './index.ts';

// Captures the Messages request body, then answers 400 so the SDK neither streams nor retries.
async function requestFor(model: string | undefined, configured?: string) {

    const workspace = await mkdtemp(join(tmpdir(), 'claude-models-'));

    let body: Record<string, unknown> = {};

    let beta = '';

    const fetch = (async (_url: string, init: RequestInit) => {

        body = JSON.parse(String(init.body));
        beta = new Headers(init.headers).get('anthropic-beta') ?? '';

        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'stop' } }, { status: 400 });
    }) as unknown as typeof globalThis.fetch;

    const provider = $$claude.create({ apiKey: 'fixture', model: configured, fetch });

    try {

        const events = provider.run({
            sessionId: 'session-1',
            experimentId: 'experiment-1',
            workspace,
            model,
            message: 'Make a wheel',
            instructions: 'Design rules',
            task: { requirements: 'Make a wheel' },
            previousIterations: [],
        });

        await expect(
            (async () => {

                for await (const _ of events);
            })(),
        ).rejects.toThrow();
    } finally {

        await rm(workspace, { recursive: true, force: true });
    }

    return { body, beta, models: provider.models ?? [] };
}

test('the picked model runs, and a configured Haiku default carries no refusal fallback', async () => {

    const sonnet = await requestFor('claude-sonnet-5-6');

    expect(sonnet.body.model).toBe('claude-sonnet-5-6');
    expect(sonnet.body.fallbacks).toBe('default');
    expect(sonnet.beta).toContain('server-side-fallback-2026-07-01');

    const fable = await requestFor('claude-fable-5-2');

    expect(fable.body.model).toBe('claude-fable-5-2');
    expect(fable.body.fallbacks).toBe('default');
    expect(fable.body.thinking).toEqual({ type: 'adaptive', display: 'titles' });
    expect('tool_choice' in fable.body).toBe(false);

    // Haiku is not offered: a stale pick runs the default instead.
    const stale = await requestFor('claude-haiku-5-5');

    expect(stale.body.model).toBe('claude-opus-5-6');

    const haiku = await requestFor(undefined, 'claude-haiku-5-5');

    expect(haiku.body.model).toBe('claude-haiku-5-5');
    expect('fallbacks' in haiku.body).toBe(false);
    expect(haiku.beta).not.toContain('server-side-fallback');
});

test('an unknown model falls back to the default, which leads the list', async () => {

    const unknown = await requestFor('gpt-4o');

    expect(unknown.body.model).toBe('claude-opus-5-6');
    expect(unknown.models.map((model) => model.id)).toEqual(['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6']);
    expect(claudeModels.filter((model) => model.recommended).map((model) => model.id)).toEqual(['claude-opus-5-6']);
    expect(claudeModels.filter((model) => model.highUsage).map((model) => model.id)).toEqual(['claude-fable-5-2']);

    const configured = await requestFor(undefined, 'claude-sonnet-5-6');

    expect(configured.body.model).toBe('claude-sonnet-5-6');
    expect(configured.models[0]?.id).toBe('claude-sonnet-5-6');
});

test('the opening message offers no command, because Claude has only tools to work with', async () => {

    const { body } = await requestFor(undefined);

    const [first] = body.messages as { content: { text: string }[] }[];

    const text = first?.content[0]?.text ?? '';

    const [request, files] = text.split('\n\n');

    expect(Object.keys(JSON.parse(request ?? '{}'))).toEqual(['task']);
    expect(files).toBe('design.ts and assembly.json are still empty, so there is nothing to read or to search for. A new design starts with the call that writes them.');
    expect(text).not.toContain('engine');
});
