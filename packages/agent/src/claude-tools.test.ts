import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { $$claude } from './index.ts';

async function workspace() {

    const root = await mkdtemp(join(tmpdir(), 'claude-tools-'));

    const outside = await mkdtemp(join(tmpdir(), 'claude-outside-'));

    await writeFile(join(root, 'design.ts'), 'export function design() {}');
    await writeFile(join(outside, 'secret.txt'), 'outside');

    return {
        root,
        outside,
        async cleanup() {

            await rm(root, { recursive: true, force: true });
            await rm(outside, { recursive: true, force: true });
        },
    };
}

describe('Claude file tools', () => {

    test('read and edit files inside the workspace', async () => {

        const { root, cleanup } = await workspace();

        try {

            expect(await $$claude.runTool(root, 'Read', { path: 'design.ts' }, false)).toBe('export function design() {}');
            expect(await $$claude.runTool(root, 'Edit', { path: 'design.ts', old_string: '{}', new_string: '{ return {}; }' }, false)).toBe('Edited design.ts');
        } finally {

            await cleanup();
        }
    });

    test('return a picture as an image and everything else as text', async () => {

        const { root, cleanup } = await workspace();

        try {

            await writeFile(join(root, 'preview.png'), Uint8Array.from([137, 80, 78, 71]));

            expect(await $$claude.runTool(root, 'Read', { path: 'preview.png' }, true)).toEqual([
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw==' } },
            ]);

            await expect($$claude.runTool(root, 'Read', { path: 'missing.ts' }, true)).rejects.toThrow('File not found');
            await expect($$claude.runTool(root, 'Bash', { command: 'ls' }, false)).rejects.toThrow('Unknown tool');
        } finally {

            await cleanup();
        }
    });

    test('refuse paths and links that leave the workspace', async () => {

        const { root, outside, cleanup } = await workspace();

        try {

            await symlink(join(outside, 'secret.txt'), join(root, 'link.txt'));
            await symlink(outside, join(root, 'folder'));

            for (const path of ['../secret.txt', join(outside, 'secret.txt'), 'link.txt', 'folder/secret.txt'])
                await expect($$claude.runTool(root, 'Read', { path }, false)).rejects.toThrow();

            await expect($$claude.runTool(root, 'Write', { path: 'folder/new.txt', content: 'x' }, false)).rejects.toThrow('inside the design workspace');
            await expect($$claude.runTool(root, 'Write', { path: 'link.txt', content: 'x' }, false)).rejects.toThrow('Not a regular file');
            await expect($$claude.runTool(root, 'Write', { path: 'design.ts', content: 'x' }, true)).rejects.toThrow('may only read');
        } finally {

            await cleanup();
        }
    });
});
