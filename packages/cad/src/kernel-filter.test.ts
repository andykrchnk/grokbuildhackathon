import { test } from 'node:test';
import assert from 'node:assert/strict';

import { kernelFilter } from './kernel-filter.ts';

const X64 = 0xc000003e;

const ARM64 = 0xc00000b7;

const filter = kernelFilter();

const program = Array.from({ length: filter.length / 8 }, (_, index) => {

    const at = new DataView(filter.buffer, filter.byteOffset + index * 8, 8);

    return { code: at.getUint16(0, true), yes: at.getUint8(2), no: at.getUint8(3), value: at.getUint32(4, true) };
});

/** Runs the filter as the kernel does, on one system call. */
function answer(arch: number, call: number, firstArgument = 0) {

    const data = new Map([
        [0, call],
        [4, arch],
        [16, firstArgument],
    ]);

    let held = 0;

    for (let index = 0; index < program.length; index++) {

        const { code, yes, no, value } = program[index];

        if (code === 0x20) held = data.get(value) ?? assert.fail('loads from ' + value);
        else if (code === 0x05) index += value;
        else if (code === 0x15) index += held === value ? yes : no;
        else if (code === 0x25) index += held > value ? yes : no;
        else if (code === 0x45) index += held & value ? yes : no;
        else if (code === 0x06) return ({ 0x7fff0000: 'allowed', 0x00050001: 'EPERM', 0x00050026: 'ENOSYS' } as Record<number, string>)[value] ?? assert.fail('answers ' + value);
        else assert.fail('instruction ' + code);
    }

    return assert.fail('runs past its end');
}

// Numbers from the tables of Linux 6.12, written down apart from the ones in the filter: [x86-64, arm64].
const refused = {
    socket: [41, 198],
    connect: [42, 203],
    accept: [43, 202],
    accept4: [288, 242],
    bind: [49, 200],
    listen: [50, 201],
    sendto: [44, 206],
    sendmsg: [46, 211],
    sendmmsg: [307, 269],
    io_uring_setup: [425, 425],
    io_uring_enter: [426, 426],
    io_uring_register: [427, 427],
    ptrace: [101, 117],
    process_vm_readv: [310, 270],
    process_vm_writev: [311, 271],
    process_madvise: [440, 440],
    pidfd_getfd: [438, 438],
    pidfd_send_signal: [424, 424],
    kcmp: [312, 272],
    fork: [57],
    vfork: [58],
    unshare: [272, 97],
    setns: [308, 268],
    shmget: [29, 194],
    semget: [64, 190],
    msgget: [68, 186],
    mq_open: [240, 180],
    bpf: [321, 280],
    perf_event_open: [298, 241],
    userfaultfd: [323, 282],
    add_key: [248, 217],
    request_key: [249, 218],
    keyctl: [250, 219],
};

// Node needs these for files, memory, threads, its event loop and the pipes to the server, and setpriv
// needs the last ones after it has loaded the filter.
const needed = {
    read: [0, 63],
    write: [1, 64],
    writev: [20, 66],
    openat: [257, 56],
    close: [3, 57],
    mmap: [9, 222],
    mprotect: [10, 226],
    munmap: [11, 215],
    futex: [202, 98],
    epoll_create1: [291, 20],
    epoll_ctl: [233, 21],
    epoll_pwait: [281, 22],
    eventfd2: [290, 19],
    pipe2: [293, 59],
    socketpair: [53, 199],
    getsockopt: [55, 209],
    getsockname: [51, 204],
    ioctl: [16, 29],
    getrandom: [318, 278],
    exit_group: [231, 94],
    tgkill: [234, 131],
    execve: [59, 221],
    prctl: [157, 167],
    capset: [126, 91],
    setresuid: [117, 147],
    setresgid: [119, 149],
    setgroups: [116, 159],
};

test('the filter refuses the same calls on both processor types and stops nothing else', () => {

    for (const [index, arch] of [X64, ARM64].entries()) {

        const numbers = Object.values(refused).flatMap((pair) => pair.slice(index, index + 1));

        for (const [name, pair] of Object.entries(refused)) if (index in pair) assert.equal(answer(arch, pair[index]), 'EPERM', name);

        for (const [name, pair] of Object.entries(needed)) assert.equal(answer(arch, pair[index]), 'allowed', name);

        // Nothing is refused by accident: these are all the calls that do not go through.
        const stopped = Array.from({ length: 463 }, (_, call) => call).filter((call) => answer(arch, call, 0x10000) !== 'allowed');

        assert.deepEqual(
            stopped,
            [...numbers, 435].sort((a, b) => a - b),
        );
    }
});

test('a design gets threads but no other program', () => {

    // What glibc asks for in pthread_create, fork and a new user namespace.
    const thread = 0x3d0f00;

    for (const [arch, clone] of [
        [X64, 56],
        [ARM64, 220],
    ]) {

        assert.equal(answer(arch, clone, thread), 'allowed');
        assert.equal(answer(arch, clone, 0x1200011), 'EPERM');
        assert.equal(answer(arch, clone, 0x10000011), 'EPERM');

        // glibc takes the older clone only when clone3 does not exist.
        assert.equal(answer(arch, 435), 'ENOSYS');
    }
});

test('calls under other numbers do not slip through', () => {

    // A socket as a 32-bit program asks for it on x86-64 (i386) and arm64 (arm), and through the x32 numbers.
    assert.equal(answer(0x40000003, 359), 'EPERM');
    assert.equal(answer(0x40000028, 281), 'EPERM');
    assert.equal(answer(X64, 0x40000000 + 41), 'ENOSYS');
    assert.equal(answer(ARM64, 463), 'ENOSYS');
});

test('the kernel accepts the program', () => {

    // Its rules: whole instructions, at most 4096, every jump lands inside, and an answer at the end.
    assert.equal(filter.length % 8, 0);
    assert.ok(program.length <= 4096);
    assert.equal(program.at(-1)?.code, 0x06);

    for (const [index, { code, yes, no, value }] of program.entries()) {

        const furthest = code === 0x05 ? value : Math.max(yes, no);

        assert.ok(index + furthest + 1 < program.length || code === 0x06, 'instruction ' + index);
    }
});
