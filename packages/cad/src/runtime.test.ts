import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DesignFormatError } from '@repo/types';

import { $$cad } from './index.ts';
import { source } from './testing.ts';

process.env.CAD_RUNTIME ??= 'process';

const runtime = $$cad.initialize();

/** A design with one part. The body starts on line 3. */
const crank = (body: string, before = '') => source(before + "import * as r from 'replicad';\nexport function design() {\n" + body + '\nreturn { crank };\n}', ['crank']);

const build = (body: string, before?: string) => $$cad.compileDesign(runtime, crank(body, before));

const box = 'r.makeBox([0, 0, 0], [10, 10, 10])';

// The first test, because the user of the first compiler place is this one, whom its folder can be given to.
test('a server that runs as root builds nothing without the guard', { skip: process.getuid?.() === 0 }, async () => {

    const { TMPDIR, CAD_UID, CAD_GID } = process.env;

    const { getuid } = process;

    const folder = mkdtempSync(join(tmpdir(), 'tendon-guard-test-'));

    const ids = { CAD_UID: String(process.getuid?.()), CAD_GID: String(process.getgid?.()) };

    const compile = () => build('const crank = ' + box + ';');

    process.getuid = () => 0;

    try {

        // This process has no right to switch users, which only shows once setpriv tries.
        Object.assign(process.env, ids, { TMPDIR: folder });

        await assert.rejects(compile(), (error: Error) => {

            assert.match(error.message, /could not start the CAD compiler safely/);
            assert.match(String(error.cause), /setpriv/);

            return true;
        });

        delete process.env.CAD_UID;
        await assert.rejects(compile(), /Set CAD_UID and CAD_GID/);

        // No folder of a build stays behind, only the one with the filter.
        assert.equal(readdirSync(folder).length, 1);
    } finally {

        process.getuid = getuid;

        for (const [name, value] of Object.entries({ TMPDIR, CAD_UID, CAD_GID })) {

            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }

        rmSync(folder, { recursive: true, force: true });
    }
});

test('a broken design names the line, the call and a way out', { timeout: 60_000 }, async () => {

    const cases: [body: string, message: RegExp][] = [
        ['const crank = ' + box + '\n.filet(2);', /^design\.ts line [34]: TypeError: .*filet is not a function/],
        ['const crank = ' + box + '.fillet(20);', /^design\.ts line 3: OpenCascade rejected fillet\(\).*smaller radius/],
        ['const crank = r.makeBox([0, 0, 0], [10, Math.sqrt(-1), 10]);', /^design\.ts line 3: .*NaN/],
        ["const crank = r.drawCircle(5).sketchOnPlane('XY').extrude(0);", /"crank" has no volume/],
        ["const crank = r.drawCircle(5).sketchOnPlane('XY');", /^design\.ts.*"crank".*(extrude|revolve)/],
        ['const crank = ' + box + '.cut(r.makeBox([-1, -1, -1], [11, 11, 11]));', /"crank" (is empty|has no volume)/],
        ['const points = [[1, 2]];\nconst crank = r.makeSphere(points[3][0]);', /^design\.ts line 4: TypeError: Cannot read/],
        ['const crank = r.makeSphere(4;', /^design\.ts: invalid TypeScript on line 3: '\)' expected/],
    ];

    await Promise.all(
        cases.map(([body, message]) =>
            assert.rejects(build(body), (error) => {

                assert.ok(error instanceof DesignFormatError);
                assert.match(error.message, message);
                assert.ok(error.message.length <= 500);

                return true;
            }),
        ),
    );

    // The assembly asks for a part the design does not return.
    const wrong = source(crank('const crank = ' + box + ';').design, ['wheel']);

    await assert.rejects($$cad.compileDesign(runtime, wrong), /missing geometry for wheel/);
});

test('messages from a design carry no host paths or control characters', async () => {

    const thrown = "throw new Error('first \\u202e line\\n\\tat /Users/someone/secret/file.ts ' + import.meta.url + ' ' + 'x'.repeat(5000));\n";

    await assert.rejects(build('const crank = ' + box + ';', thrown), (error: Error) => {

        assert.match(error.message, /^design\.ts line 1: first line at file\.ts/);
        assert.ok(error.message.length <= 500);
        assert.doesNotMatch(error.message, /[\p{C}]|\/Users|\/private|packages\/cad/u);

        return true;
    });
});

test('the sandbox gives a design no process, files or network modules', async () => {

    await assert.rejects(build('const crank = r.makeSphere((globalThis as any).process.pid);'), { message: /^design\.ts line 3: TypeError/ });
    await assert.rejects(build('const crank = ' + box + ';', "import { readFileSync } from 'node:fs';\n"), DesignFormatError);

    // Node's console carries its output sockets, whose class can open connections.
    const socket = 'new (console as any)._stdout.constructor().connect(9, "127.0.0.1");\nconst crank = ' + box + ';';

    await assert.rejects(build(socket), { message: /^design\.ts line 3: TypeError/ });

    // Logging must not mix with the mesh on stdout.
    assert.equal((await build("console.log('hello');\nconst crank = " + box + ';')).parts[0].mesh.triangles.length, 12);
});

test('the check for a server finds what a computer without a guard does not keep away', { skip: process.getuid?.() === 0 }, async () => {

    // Without root there is no other system user and no kernel filter, and the check has to say so.
    const problems = await runtime.findIsolationProblems?.();

    assert.match(problems?.join() ?? '', /shares the system user of the server.*network \(open\)/);
});

test('builds wait for a free compiler and can give up while waiting', { timeout: 60_000 }, async () => {

    const waiting = new AbortController();

    const builds = Array.from({ length: 8 }, (_, i) => $$cad.compileDesign(runtime, crank('const crank = r.makeSphere(' + (i + 1) + ');')));

    const last = $$cad.compileDesign(runtime, crank('const crank = r.makeSphere(20);'), waiting.signal).then(
        () => 'built',
        () => 'left',
    );

    waiting.abort();

    // A cancelled build leaves at once instead of holding its place in the queue, where it would see others finish first.
    assert.equal(await Promise.race([last, ...builds.map((build) => build.then(() => 'another one finished'))]), 'left');

    const designs = await Promise.all(builds);

    assert.ok(designs.every(({ parts }) => parts[0].mesh.triangles.length > 100));
});

test('an endless loop ends with a reason', { timeout: 60_000 }, async () => {

    await assert.rejects(build('const crank = ' + box + ';\nwhile (true) {}'), /ran longer than \d+ s and stopped inside design\(\).*endless loops/);
});
