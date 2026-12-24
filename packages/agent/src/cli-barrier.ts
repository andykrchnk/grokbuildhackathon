import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { makeFolderSync } from './cli-folder.ts';

import type { RunAs } from './index.ts';

// Keeps a tool on a server from starting other programs. Its own options are not enough: an organization can send
// settings to the tools of its members, and a hook, a notification or an MCP server in them is a command that the
// tool then runs. Anybody can have an organization, so the kernel has to refuse it, whatever the settings say.

/** The system user a tool runs as. `barrier`: the arguments of setpriv that keep it from starting other programs. */
export type SystemUser = RunAs & { barrier?: readonly string[] };

// The number of each call in Linux: [x86-64, arm64]. An older one that arm64 never had stands alone.
const REFUSED: Readonly<Record<string, readonly number[]>> = {
    // Starting other programs. See also clone below.
    fork: [57],
    vfork: [58],

    // Making another program do it.
    ptrace: [101, 117],
    process_vm_readv: [310, 270],
    process_vm_writev: [311, 271],
    pidfd_getfd: [438, 438],

    // Parts of the kernel that no tool needs, and that could be a way around the filter.
    io_uring_setup: [425, 425],
    unshare: [272, 97],
    setns: [308, 268],
    bpf: [321, 280],
    perf_event_open: [298, 241],
    userfaultfd: [323, 282],
    add_key: [248, 217],
    request_key: [249, 218],
    keyctl: [250, 219],
};

const CLONE = [56, 220] as const;

const CLONE3 = 435;

// Set for a new thread of the same program, which every tool needs, and never for a new program.
const CLONE_THREAD = 0x10000;

// Calls added to Linux later. It also covers the x32 calls of x86-64, whose numbers start far higher.
const LAST_KNOWN = 462;

// AUDIT_ARCH_X86_64 and AUDIT_ARCH_AARCH64.
const ARCHITECTURES = [0xc000003e, 0xc00000b7];

// Where the kernel puts what the filter can look at (struct seccomp_data).
const [CALL, ARCHITECTURE, FIRST_ARGUMENT] = [0, 4, 16];

const ALLOW = 0x7fff0000;

// "Not permitted", and "does not exist", after which a program falls back to an older call.
const [REFUSE, NOT_THERE] = [0x00050001, 0x00050026];

// The few instructions of classic BPF used here.
const [LOAD, JUMP, IF_EQUAL, IF_GREATER, IF_ANY_BIT, RETURN] = [0x20, 0x05, 0x15, 0x25, 0x45, 0x06];

/** `yes` and `no` say how many instructions to skip. */
type Instruction = readonly [code: number, yes: number, no: number, value: number];

/** Ends with `result` when the condition holds, and goes on with the next instruction otherwise. */
const answer = (condition: number, value: number, result: number): Instruction[] => [
    [condition, 0, 1, value],
    [RETURN, 0, 0, result],
];

function rulesOf(architecture: 0 | 1): Instruction[] {

    const refused = Object.values(REFUSED).flatMap((numbers) => numbers.slice(architecture, architecture + 1));

    return [
        [LOAD, 0, 0, CALL],
        ...answer(IF_GREATER, LAST_KNOWN, NOT_THERE),
        // Its flags lie in memory, where a filter cannot look. The older clone does the same.
        ...answer(IF_EQUAL, CLONE3, NOT_THERE),
        ...refused.flatMap((number) => answer(IF_EQUAL, number, REFUSE)),
        [IF_EQUAL, 1, 0, CLONE[architecture]],
        [RETURN, 0, 0, ALLOW],
        [LOAD, 0, 0, FIRST_ARGUMENT],
        ...answer(IF_ANY_BIT, CLONE_THREAD, ALLOW),
        [RETURN, 0, 0, REFUSE],
    ];
}

/** A kernel filter (seccomp) with which a program can start threads but no process. `packages/cad` has a stricter one for the compiler, which also takes the network away. */
export function processFilter() {

    const sections = ARCHITECTURES.flatMap((architecture, index): Instruction[] => {

        const rules = rulesOf(index as 0 | 1);

        return [[IF_EQUAL, 1, 0, architecture], [JUMP, 0, 0, rules.length], ...rules];
    });

    // Every other type, such as 32-bit programs, has numbers of its own, so all its calls are refused.
    const program: Instruction[] = [[LOAD, 0, 0, ARCHITECTURE], ...sections, [RETURN, 0, 0, REFUSE]];

    const bytes = new DataView(new ArrayBuffer(program.length * 8));

    program.forEach(([code, yes, no, value], index) => {

        bytes.setUint16(index * 8, code, true);
        bytes.setUint8(index * 8 + 2, yes);
        bytes.setUint8(index * 8 + 3, no);
        bytes.setUint32(index * 8 + 4, value, true);
    });

    return new Uint8Array(bytes.buffer);
}

let filterFile: string | undefined;

/** The file with the filter. Only the server can open the folder around it, so no tool can change it for the next one. */
function getFilter() {

    // Some systems clear the folder for temporary files while the server runs.
    if (filterFile && existsSync(filterFile)) return filterFile;

    filterFile = join(makeFolderSync('tendon-tools'), 'filter.bpf');
    writeFileSync(filterFile, processFilter(), { mode: 0o600 });

    return filterFile;
}

function realPath(path: string) {

    try {

        return realpathSync(path);
    } catch {

        // Its start says what is wrong with it.
        return path;
    }
}

/**
 * The same user without the right to start other programs. `helpers`: programs next to the executable that it does not
 * work without. Then it needs new processes, so another part of the kernel (Landlock) refuses every file but these.
 * When the kernel can do neither, setpriv does not start the tool.
 */
export function confine(user: RunAs, executable: string, helpers: readonly string[] = []): SystemUser {

    if (!helpers.length)
        return {
            ...user,
            // Asked for at each start, because the file can be a new one by then.
            get barrier() {

                return ['--seccomp-filter=' + getFilter()];
            },
        };

    const program = realPath(executable);

    const files = [program, ...helpers.map((name) => join(dirname(program), name)).filter((path) => existsSync(path))];

    return { ...user, barrier: ['--landlock-access=fs:execute', ...files.map((path) => '--landlock-rule=path-beneath:execute:' + path)] };
}
