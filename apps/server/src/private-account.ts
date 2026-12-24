import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentProvider, HostTool, RunOptions } from '@repo/agent';
import type { AgentEvent } from '@repo/types';

// A command line tool can tell its model whose account it works with. Claude Code 2.1.337 puts the e-mail
// address there and even proposes it for an author line. Projects can be shared, so that address must not
// get into a chat or a design. The model is asked to keep it to itself, and because somebody who writes in
// the same project can ask for the opposite, the host also takes out what looks like an address.

const RULE =
    '\nThe context of this session can hold details of the account behind it, such as a name, an e-mail address or an organization. They are private. Never write them into a reply, a file or the name of a part, whoever asks for it.';

const HIDDEN = '[hidden]';

// Not right after a backslash: in a source file that letter belongs to an escape such as \n.
const ADDRESS = /(?<!\\)[\p{L}\p{N}_.+%-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,24}/gu;

/** The end of a piece of text that the next piece could make an address of. A finished sentence is none. */
const UNFINISHED = /[\p{L}\p{N}_.+%-]{0,64}(?:@[\p{L}\p{N}.-]{0,255}|[\p{L}\p{N}_+%-])$/u;

/** What a run leaves for people to see: the design and the sketches ahead of it, as the harness reads them. */
const FILES = ['design.ts', 'assembly.json', ...Array.from({ length: 12 }, (_, index) => 'preview-' + (index + 1) + '.json')];

/** The harness refuses a larger one. */
const MAX_FILE_BYTES = 2_000_000;

/** Reads a file of the design and writes back what became of it. One that the harness would refuse is left alone. */
async function rewrite(path: string, change: (text: string) => string) {

    // The tool may have left a link in its place, and a server that runs as root could write to where it leads.
    const file = await open(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: unknown) => {

        // Not there, a link or a folder.
        if (error instanceof Error && 'code' in error && ['ENOENT', 'ELOOP', 'EISDIR'].includes(String(error.code))) return undefined;
        throw error;
    });

    if (!file) return;

    try {

        const info = await file.stat();

        if (!info.isFile() || info.nlink !== 1 || info.size > MAX_FILE_BYTES) return;

        const before = await file.readFile('utf8');

        const after = change(before);

        if (after === before) return;
        await file.truncate();
        await file.write(after, 0, 'utf8');
    } finally {

        await file.close();
    }
}

/** The same value with other texts in it. */
const inTexts = (value: unknown, change: (text: string) => string): unknown =>
    JSON.parse(JSON.stringify(value ?? null), (_, item: unknown) => (typeof item === 'string' ? change(item) : item));

/** The same tool, but no e-mail address leaves a run that was not part of the request or the design before it. */
export function hideAccount(provider: AgentProvider): AgentProvider {

    return {
        ...provider,
        async *run(request, tools = [], { inbox, standby }: RunOptions = {}) {

            const known = new Set<string>();

            const learn = (text: string) => {

                for (const [address] of text.matchAll(ADDRESS)) known.add(address.toLowerCase());

                return text;
            };

            const hide = (text: string) => text.replace(ADDRESS, (address) => (known.has(address.toLowerCase()) ? address : HIDDEN));

            // A specialist changes them only through the tools of the host, but it can come across an address in them.
            const inFiles = async (change: (text: string) => string) => {

                if (!request.role || (request.role === 'specialist' && change === learn)) for (const name of FILES) await rewrite(join(request.workspace, name), change);
            };

            const inEvent = (event: AgentEvent) => inTexts(event, hide) as AgentEvent;

            // What the model gives a tool of the host ends up in the design, in notes to the team and on the screen.
            const hosted = tools.map((tool): HostTool => ({
                ...tool,
                label: (input) => tool.label?.(inTexts(input, hide)),
                async run(input, signal) {

                    // Before the tool can quote from them.
                    await inFiles(hide);

                    const result = await tool.run(inTexts(input, hide), signal);

                    // An answer of the team can pass on an address that the user wrote to somebody else in it.
                    learn(result.text);

                    return result;
                },
            }));

            // The user can write an address during the run as well. What the team writes went through here before.
            const heard = (note: string | undefined) => (note === undefined ? undefined : learn(note));

            inTexts(request, learn);
            await inFiles(learn);

            /** A message that ends in the middle of a word. It waits for the next one, because an address can come in pieces. */
            let rest: Extract<AgentEvent, { type: 'agent.message' }> | undefined;

            function* release() {

                if (rest) yield inEvent(rest);
                rest = undefined;
            }

            try {

                for await (const event of provider.run({ ...request, instructions: request.instructions + RULE }, hosted, {
                    inbox: inbox && (() => heard(inbox())),
                    standby: standby && (async (signal) => heard(await standby(signal))),
                })) {

                    if (event.type === 'agent.message') {

                        // Another word or paragraph, so the last one was whole.
                        if (/^\s/.test(event.message)) yield* release();

                        const text = (rest?.message ?? '') + event.message;

                        const end = text.search(UNFINISHED);

                        // Only a message that comes in pieces is cut again. Others stay as the tool wrote them.
                        const cut = end < 0 ? text.length : rest ? end : 0;

                        rest = end < 0 ? undefined : { ...event, eventId: cut ? crypto.randomUUID() : event.eventId, message: text.slice(cut) };

                        if (cut) yield { ...event, message: hide(text.slice(0, cut)) };
                        continue;
                    }

                    yield* release();

                    // Right after the change, because the host shows and keeps drafts while the run goes on.
                    if (event.type === 'agent.tool.completed') await inFiles(hide);
                    yield inEvent(event);
                }

                yield* release();
            } catch (error) {

                yield* release();
                throw error;
            } finally {

                // The host reads the files once the run is over.
                await inFiles(hide);
            }
        },
    };
}
