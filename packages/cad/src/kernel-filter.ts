/**
 * The kernel filter (seccomp) for the CAD compiler: a list of system calls it may not make. Node's own
 * permission rules know no network, so this is what keeps a design off it.
 *
 * A refused call answers "not permitted" and the program carries on, because Node tries io_uring at every
 * start and does without it. Calls that only root may make are not listed: the compiler never has those rights.
 */

// The number of each call in Linux: [x86-64, arm64]. An older one that arm64 never had stands alone.
// Sources: arch/x86/entry/syscalls/syscall_64.tbl and scripts/syscall.tbl of Linux 6.12.
const REFUSED: Record<string, readonly number[]> = {
    // Network and local sockets. A socketpair() stays possible, because it only reaches its own other end.
    socket: [41, 198],
    connect: [42, 203],
    accept: [43, 202],
    accept4: [288, 242],
    bind: [49, 200],
    listen: [50, 201],
    sendto: [44, 206],
    sendmsg: [46, 211],
    sendmmsg: [307, 269],

    // io_uring can do all of the above without making those calls, so no filter would see it.
    io_uring_setup: [425, 425],
    io_uring_enter: [426, 426],
    io_uring_register: [427, 427],

    // Looking into other programs, or changing them.
    ptrace: [101, 117],
    process_vm_readv: [310, 270],
    process_vm_writev: [311, 271],
    process_madvise: [440, 440],
    pidfd_getfd: [438, 438],
    pidfd_send_signal: [424, 424],
    kcmp: [312, 272],

    // Starting other programs. See also clone below.
    fork: [57],
    vfork: [58],

    // A new namespace would hand out rights the compiler does not have.
    unshare: [272, 97],
    setns: [308, 268],

    // Memory and queues that outlive the build, where the next design could find them.
    shmget: [29, 194],
    semget: [64, 190],
    msgget: [68, 186],
    mq_open: [240, 180],

    // Large parts of the kernel that no design needs.
    bpf: [321, 280],
    perf_event_open: [298, 241],
    userfaultfd: [323, 282],
    add_key: [248, 217],
    request_key: [249, 218],
    keyctl: [250, 219],
};

const CLONE = [56, 220] as const;

const CLONE3 = 435;

// Set for a new thread of the same program, which Node needs, and never for a new program.
const CLONE_THREAD = 0x10000;

// Calls added to Linux after the lists above. It also covers the x32 calls of x86-64, whose numbers start far higher.
const LAST_KNOWN = 462;

// AUDIT_ARCH_X86_64 and AUDIT_ARCH_AARCH64.
const ARCHITECTURES = [0xc000003e, 0xc00000b7];

// Where the kernel puts what the filter can look at (struct seccomp_data).
const CALL = 0;

const ARCHITECTURE = 4;

const FIRST_ARGUMENT = 16;

const ALLOW = 0x7fff0000;

// SECCOMP_RET_ERRNO with EPERM (1) or ENOSYS (38).
const REFUSE = 0x00050001;

// Programs fall back to an older call when a newer one does not exist, but not when it is refused.
const NOT_THERE = 0x00050026;

// The few instructions of classic BPF used here.
const LOAD = 0x20;

const JUMP = 0x05;

const IF_EQUAL = 0x15;

const IF_GREATER = 0x25;

const IF_ANY_BIT = 0x45;

const RETURN = 0x06;

/** `yes` and `no` say how many instructions to skip. */
type Instruction = [code: number, yes: number, no: number, value: number];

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

/** The filter as `setpriv --seccomp-filter` reads it. One program serves both processor types. */
export function kernelFilter(): Uint8Array {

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
