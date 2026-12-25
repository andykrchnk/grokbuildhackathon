import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildCommand, createWorkFolder, guarded, guardOf, isolationProblems, libraryFolders, nodeRules, PACKAGE_ROOT, probeCommand } from './compiler-process.ts';
import { kernelFilter } from './kernel-filter.ts';

const guard = { uid: 1002, gid: 1000, filter: '/root-only/filter.bpf' };

test('under root every build goes through the user switch and the kernel filter', () => {

    const command = buildCommand('/tmp/work', guard);

    const start = command.indexOf('setpriv');

    assert.deepEqual(command.slice(0, 2), ['sh', '-c']);
    assert.deepEqual(command.slice(start, start + 6), ['setpriv', '--reuid=1002', '--regid=1000', '--clear-groups', '--no-new-privs', '--seccomp-filter=/root-only/filter.bpf']);
    assert.equal(command[start + 7], '--permission');
    assert.equal(command.at(-1), join(PACKAGE_ROOT, 'runner', 'run.mjs'));

    // The check at start-up proves the same guard. Only Node's own rules and the script differ.
    const probe = probeCommand(guard);

    assert.deepEqual(probe.slice(0, start + 7), command.slice(0, start + 7));
    assert.equal(probe.length, start + 9);
});

test('a server that runs as root never builds without a guard', () => {

    for (const env of [{}, { CAD_UID: '0' }, { CAD_UID: 'node' }, { CAD_UID: '1000', CAD_GID: '0' }]) assert.throws(() => guardOf(0, env, true), /CAD_UID/);

    const first = guardOf(0, { CAD_UID: '1000', CAD_GID: '1000' }, true);

    const third = guardOf(2, { CAD_UID: '1000', CAD_GID: '1000' }, true);

    try {

        assert.equal(first?.uid, 1000);
        assert.equal(third?.uid, 1002);
        assert.equal(statSync(first!.filter).size, kernelFilter().length);
    } finally {

        rmSync(join(first!.filter, '..'), { recursive: true, force: true });
    }

    // On somebody's own computer there is nobody to switch to.
    assert.equal(guardOf(0, { CAD_UID: '1000' }, false), undefined);
    assert.deepEqual(guarded(['node', 'x']), ['node', 'x']);
});

test('a build reads its libraries and its own folder, and writes only there', () => {

    const work = createWorkFolder();

    const other = createWorkFolder();

    try {

        assert.equal(statSync(work).mode & 0o777, 0o700);
        assert.ok(!work.startsWith(PACKAGE_ROOT));

        const [, opencascade] = libraryFolders().slice(1);

        const paths = {
            runner: join(PACKAGE_ROOT, 'runner', 'run.mjs'),
            booleans: join(PACKAGE_ROOT, 'runner', 'booleans.mjs'),
            extent: join(PACKAGE_ROOT, 'runner', 'extent.mjs'),
            library: join(opencascade, 'replicad-opencascadejs', 'package.json'),
            own: join(work, 'design.ts'),
            other: join(other, 'design.ts'),
            package: join(PACKAGE_ROOT, 'src', 'index.ts'),
            repository: join(PACKAGE_ROOT, '..', '..', 'package.json'),
            system: '/proc/1/environ',
        };

        const script = `const may = (what) => Object.entries(${JSON.stringify(paths)}).filter(([, path]) => process.permission.has(what, path)).map(([name]) => name);
            console.log(JSON.stringify({ read: may('fs.read'), write: may('fs.write'), child: process.permission.has('child') }))`;

        const result = execFileSync(process.execPath, [...nodeRules(work), '-e', script], { encoding: 'utf8', cwd: work });

        assert.deepEqual(JSON.parse(result), { read: ['runner', 'booleans', 'extent', 'library', 'own'], write: ['own'], child: false });
    } finally {

        for (const folder of [work, other]) rmSync(folder, { recursive: true, force: true });
    }
});

test('the answers of the probe count only when all of them are right', () => {

    assert.deepEqual(isolationProblems('1002 refused EPERM\n', guard), []);

    for (const answers of ['0 refused EPERM', '1002 readable EPERM', '1002 refused open', '1002 refused EACCES', '1002 refused', ''])
        assert.ok(isolationProblems(answers, guard).length, answers);

    assert.match(isolationProblems('1002 refused EPERM')[0], /shares the system user/);
});

// Loading a filter needs no root, but a setpriv that can: util-linux 2.41 has it.
const hasFilters = process.platform === 'linux' && /--seccomp-filter/.test(spawnSync('setpriv', ['--help'], { encoding: 'utf8' }).stdout ?? '');

test('with the kernel filter a design builds and Node gets no socket', { skip: !hasFilters }, () => {

    const work = createWorkFolder();

    const filter = join(work, 'filter.bpf');

    writeFileSync(filter, kernelFilter());

    const run = ([program, ...args]: string[], input?: string) =>
        execFileSync('setpriv', ['--no-new-privs', '--seccomp-filter=' + filter, program, ...args], {
            encoding: 'utf8',
            input,
            cwd: work,
            env: { PATH: process.env.PATH, CAD_WORK_DIR: work, HOME: work },
        });

    try {

        assert.equal(run(probeCommand()).trim().split(' ')[2], 'EPERM');

        const design = "import { makeBox } from 'replicad';\nexport function design() { return { box: makeBox([0, 0, 0], [1, 1, 1]) }; }";

        assert.equal(JSON.parse(run(buildCommand(work), JSON.stringify({ design, keys: ['box'] })))[0].triangles.length, 36);
    } finally {

        rmSync(work, { recursive: true, force: true });
    }
});
