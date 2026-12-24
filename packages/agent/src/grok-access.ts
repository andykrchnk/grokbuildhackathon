import { readdirSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';

// Permission rules hold back the file tools of the CLI, and a deny rule always wins. Its sandbox is no
// help: every profile that lets it write the design also lets it read the whole computer.
// Rules have no "everything but", so these patterns spell it out, folder by folder on the path to
// the design: whatever starts differently there is closed.
//
// The end of a name, as in `a*`, is the only wildcard that works in all parts of Grok 2.0.21. Its
// read tool checks the rules once more by itself, and there `[!a]*` and `a?*` also close the name
// that they should leave out. With them, no design file could be read.

/** Signs with a meaning in a rule or in a list of rules. */
const SPECIAL = /[*?[\]{}(),$~!\\"'`]/;

/** The disks of a Mac and of Windows do not tell letter cases apart. */
const FOLDS_CASE = process.platform === 'darwin' || process.platform === 'win32';

/** How new names start. Names that start with other signs are closed only when they exist already. */
const ALPHABET = [...'abcdefghijklmnopqrstuvwxyz0123456789._-'];

// The CLI compares its rules without letter cases, on Linux too: there `/T*` also closes `/tmp`. So whatever
// differs from the path to the design only in its letter cases has to stay open.
const fold = (name: string) => name.toLowerCase();

const holds = (outer: string, inner: string) => inner === outer || inner.startsWith(outer === sep ? sep : outer + sep);

/** The names in a folder, and the links among them that lead back to the design or into it. */
function neighbors(parent: string, folder: string) {

    try {

        const entries = readdirSync(parent, { withFileTypes: true });

        const leadsBack = (name: string) => {

            try {

                const target = realpathSync(join(parent, name));

                return holds(target, folder) || holds(folder, target);
            } catch {

                // A link that leads nowhere, or to a place this user may not see.
                return false;
            }
        };

        return {
            names: entries.map((entry) => entry.name),
            // Such as /var on a Mac, which is /private/var. A rule that closes the link also closes
            // what it leads to, and with it the design. The CLI checks a file under both names, so
            // the link can stay out of the rules without opening anything.
            links: entries.filter((entry) => entry.isSymbolicLink() && leadsBack(entry.name)).map((entry) => entry.name),
        };
    } catch {

        // A folder that may be entered but not listed.
        return { names: [], links: [] };
    }
}

/** Patterns for all names of a folder but the open ones. `isNew`: names that start like this may still come. */
function closedNames(names: string[], open: string[], isNew: (start: string) => boolean): string[] {

    const patterns = new Set<string>();

    // Where a disk tells letter cases apart, a part of the CLI could do so too. There, names keep their own.
    const signsOf = (name: string) => [...(FOLDS_CASE ? fold(name) : name)];

    const close = (at: number, closed: string[][], kept: string[][]) => {

        const starts = (own: string[][]) => own.map((name) => name.slice(0, at).join(''));

        const [start] = starts(kept);

        const mayCome = isNew(fold(start));

        // "." and ".." mean the folder itself and the one above it, so a rule for them would close the design.
        if (start && !/^\.{1,2}$/.test(start) && !kept.some((name) => name.length === at)) for (const name of closed) if (name.length === at) patterns.add(name.join(''));

        for (const sign of new Set([...closed.flatMap((name) => name.slice(at, at + 1).map(fold)), ...(mayCome ? ALPHABET : [])])) {

            // It cannot be written down. Such a neighbor differs from the design only from here on.
            if (SPECIAL.test(sign)) continue;

            const goesOn = (name: string[]) => at < name.length && fold(name[at]) === sign;

            const stillOpen = kept.filter(goesOn);

            if (stillOpen.length) {

                close(at + 1, closed.filter(goesOn), stillOpen);
                continue;
            }

            for (const name of closed.filter(goesOn)) patterns.add(name.slice(0, at + 1).join('') + '*');

            if (mayCome) for (const own of starts(kept)) for (const next of FOLDS_CASE ? [sign] : [sign, sign.toUpperCase()]) patterns.add(own + next + '*');
        }
    };

    close(0, names.map(signsOf), open.map(signsOf));

    return [...patterns];
}

/**
 * Path patterns that cover the files outside the given folder and none inside it. The folder must be
 * a real path without links. `home` is the one that `~` stands for in the CLI.
 */
export function closedPaths(folder: string, home: string): string[] {

    const patterns: string[] = [];

    const steps = folder.split(sep).filter(Boolean);

    // The CLI also checks a path that starts with ~ the way it is written.
    const below = holds(home, folder) ? home.split(sep).filter(Boolean).length : undefined;

    if (below === undefined) patterns.push('~', '~/**', '~*/**');

    let real: string = sep;

    const written: string[] = [];

    for (const [index, name] of steps.entries()) {

        const { names, links } = neighbors(real, folder);

        // The folders of later runs are called like this one up to the hyphen.
        const shared = index === steps.length - 1 ? fold(name).lastIndexOf('-') + 1 : 0;

        const startsAnew = (start: string) => !start || (shared > 0 && start.length >= shared && start.startsWith(fold(name).slice(0, shared)));

        const parents = [['', ...written], ...(below !== undefined && index >= below ? [['~', ...written.slice(below)]] : [])].map((parent) => parent.join('/') + '/');

        for (const pattern of closedNames(names, [name, ...links], startsAnew)) for (const parent of parents) patterns.push(parent + pattern, parent + pattern + '/**');

        real = join(real, name);
        // Two stars in a row would mean something else.
        written.push(
            [...name]
                .map((sign) => (SPECIAL.test(sign) ? '*' : sign))
                .join('')
                .replace(/\*+/g, '*'),
        );
    }

    return patterns;
}

/**
 * Patterns for the tools of every MCP server but the given one. An account can bring servers of its
 * own, such as one for mail, and no setting of Grok 2.0.21 leaves those out of a conversation. The
 * CLI does not tell letter cases apart here. A name with another sign is left to the question that the
 * CLI asks when no rule fits, and the answer to that is no.
 */
function closedServers(open: string): string[] {

    const start = open + '__';

    return [...start].flatMap((own, at) => [...ALPHABET, '@'].filter((sign) => sign !== own).map((sign) => start.slice(0, at) + sign + '*'));
}

type Access = {
    cwd: string;
    home: string;
    /** The model may read the design but not change it. */
    reads: boolean;
    /** The only MCP server it may use; none when left out. */
    server?: string;
};

/** The IDs from the CLI's guide. A name it does not know, such as `Edit`, would leave every tool available. */
export const fileTools = (reads: boolean) => (reads ? ['read_file'] : ['read_file', 'write', 'search_replace']);

/** What a run may do, for the command line. No tool can start a program, and the file tools stay in the design folder. */
export function limitArguments({ cwd, home, reads, server }: Access): string[] {

    return [
        // The rules below keep the file tools in the design folder, and no tool can start a program.
        // With a sandbox of Grok 2.0.21 on top, the CLI does not start with that many rules, and on
        // Linux it needs a program that containers rarely allow.
        '--sandbox',
        'off',
        // A conversation ignores this list and the next one. See `profile` in grok-talk.ts.
        '--tools',
        fileTools(reads).join(','),
        // The tools for MCP servers stay available unless they are named here. The CLI calls them
        // differently when it is signed in, and skips the names that it does not have.
        '--disallowed-tools',
        (server ? '' : 'search_tool,use_tool,CallMcpTool,GetMcpTools,') + 'ListMcpResources,FetchMcpResource,run_terminal_cmd,Execute',
        ...(reads ? ['--deny', 'Write', '--deny', 'Edit'] : ['--allow', 'Write', '--allow', 'Edit']),
        ...(server ? ['--allow', 'MCPTool(' + server + '__*)'] : []),
        // The file tools get no further than the design, whatever the sandbox allows.
        ...[
            'Bash',
            ...(server ? closedServers(server).map((pattern) => 'MCPTool(' + pattern + ')') : ['MCPTool']),
            'WebFetch',
            'WebSearch',
            ...closedPaths(cwd, home).flatMap((path) => ['Read(' + path + ')', 'Edit(' + path + ')']),
        ].flatMap((rule) => ['--deny', rule]),
        // In a conversation the CLI does not start with this mode on Linux ("only supported when the session runs on
        // the daemon"). The rules above allow the same edits, and whatever else it asks for gets a no.
        ...(server ? [] : ['--permission-mode', 'acceptEdits']),
        '--no-memory',
        '--no-plan',
        '--no-subagents',
        '--disable-web-search',
    ];
}
