import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';

import { afterAll, expect, test } from 'bun:test';
import { Glob } from 'bun';

import { closedPaths } from './grok-access.ts';

/** The CLI does not tell letter cases apart where the disk does not. */
const fold = (path: string) => (process.platform === 'darwin' ? path.toLowerCase() : path);

function rules(folder: string, home = '/nowhere') {

    const patterns = closedPaths(folder, home);

    const globs = patterns.map((pattern) => new Glob(fold(pattern)));

    return { patterns, isClosed: (path: string) => globs.some((glob) => glob.match(fold(path))) };
}

const disk = realpathSync(mkdtempSync(join(tmpdir(), 'closed-paths-')));

afterAll(() => rmSync(disk, { recursive: true, force: true }));

/** Makes files and folders on the disk. A path that ends in a slash is a folder. */
function make(...paths: string[]) {

    for (const path of paths) {

        mkdirSync(join(disk, path.endsWith('/') ? path : dirname(path)), { recursive: true });

        if (!path.endsWith('/')) writeFileSync(join(disk, path), '');
    }
}

test.each(['evaluation-Ab1_x2', 'sketch-a.B-9', '.local', 'my designs (new), [2]/žeriav', 'a/b/a/a'])('leaves %s open', (name) => {

    make('open/' + name + '/design.ts');

    const { isClosed } = rules(join(disk, 'open', name));

    for (const file of ['design.ts', 'assembly.json', 'preview.png', '.env', 'parts/wheel.ts', 'a/b/c/d.ts']) expect(isClosed(join(disk, 'open', name, file))).toBe(false);
});

test('closes everything that is there, and what may come later', () => {

    make(
        'home/anna/tmp/evaluation-Ab12/',
        'home/anna/tmp/evaluation-Ab1/',
        'home/ann/',
        'home/annabel/',
        'home/Bob/',
        'home/anna/.grok/auth.json',
        'home/anna/.env',
        'home/žofia/',
        'home/anna/tmp/evaluation/',
    );

    const { isClosed } = rules(join(disk, 'home/anna/tmp/evaluation-Ab12'));

    for (const path of [
        'home/ann',
        'home/ann/secret',
        'home/annabel/secret',
        'home/Bob/secret',
        'home/žofia/secret',
        'home/anna/.grok/auth.json',
        'home/anna/.env',
        'home/anna/tmp/evaluation/x',
        'home/anna/tmp/evaluation-Ab1/design.ts',
        // Not there yet.
        'etc/passwd',
        '.env',
        'home/carl/secret',
        'home/anna/.ssh/id',
        'home/anna/tmp/evaluation-Ab13/design.ts',
        'home/anna/tmp/evaluation-Xy99/design.ts',
        'home/anna/tmp/grok-home-x/prompt.txt',
    ])
        expect([path, isClosed(join(disk, path))]).toEqual([path, true]);

    // Of the names that start like the path to the design, only those that exist are closed.
    for (const path of ['/etc/passwd', '/usr/bin/env', '/.env']) expect([path, isClosed(path)]).toEqual([path, true]);
});

test('closes the home of the sign-in under its short name too', () => {

    make('short/anna/.grok/auth.json', 'short/anna/tmp/evaluation-Ab12/design.ts', 'short/run-1/design.ts');

    const outside = rules(join(disk, 'short/run-1'), join(disk, 'short/anna'));

    for (const path of ['~', '~/.grok/auth.json', '~/.zshrc', '~/tmp/evaluation-Ab12/design.ts', '~root/.ssh/id']) expect([path, outside.isClosed(path)]).toEqual([path, true]);

    // A design inside of that home stays open under both names, and nothing else there does.
    const inside = rules(join(disk, 'short/anna/tmp/evaluation-Ab12'), join(disk, 'short/anna'));

    for (const path of ['~/.grok/auth.json', '~/.zshrc', '~/tmp/evaluation-Xy/design.ts']) expect([path, inside.isClosed(path)]).toEqual([path, true]);

    expect(inside.isClosed('~/tmp/evaluation-Ab12/design.ts')).toBe(false);
});

test('uses only the wildcards that all parts of the CLI read the same way', () => {

    make('wild/my designs (new), $HOME [2]/{a}~b*c/', 'wild/other/', 'wild/my designs (old)/');

    // With `[!a]*` and `a?*`, Grok 2.0.21 refused to read the design itself. Stars inside of a name stand for signs that a rule cannot hold.
    for (const pattern of closedPaths(join(disk, 'wild/my designs (new), $HOME [2]/{a}~b*c'), '/nowhere')) {

        expect(pattern.replace(/^~/, '')).not.toMatch(/[?[\]{}(),$~!\\"'`]/);
        expect(pattern.replace(/\/\*\*$/, '')).not.toContain('**');
    }
});

test('has no rule that the CLI would read as a folder on the way to the design', () => {

    // The CLI folds "." and ".." away first: "/home/anna/./**" would close all of /home/anna.
    for (const pattern of closedPaths('/home/anna/.local/..cache/evaluation-Ab12', '/home/anna')) expect(normalize(pattern)).toBe(pattern);
});

test('leaves a link open that leads back to the design, and closes all others', () => {

    // As on a Mac, where /var leads to /private/var and /tmp to /private/tmp.
    make('private/var/run-1/', 'private/var/run-l/', 'private/var/run-/', 'private/tmp/', 'elsewhere/', 'va', 'vary');

    symlinkSync(join(disk, 'private/var'), join(disk, 'var'));
    symlinkSync(join(disk, 'private/tmp'), join(disk, 'tmp'));
    symlinkSync(join(disk, 'elsewhere'), join(disk, 'private-notes'));
    symlinkSync(join(disk, 'private/var/run-1'), join(disk, 'private/var/run-latest'));
    symlinkSync(join(disk, 'nowhere'), join(disk, 'broken'));

    const { isClosed } = rules(join(disk, 'private/var/run-1'));

    const closed = (path: string) => [path, isClosed(join(disk, path))];

    for (const path of ['private/var/run-1/design.ts', 'var', 'var/run-1/design.ts', 'private/var/run-latest/design.ts']) expect(closed(path)).toEqual([path, false]);

    for (const path of [
        'tmp',
        'tmp/x',
        'private/tmp/x',
        'va',
        'vary',
        'elsewhere/x',
        'private-notes/x',
        'broken',
        'private/var/run-2/x',
        'private/var/run-later/x',
        'private/var/run-l',
        'private/var/run-',
    ])
        expect(closed(path)).toEqual([path, true]);
});

test('stays short', () => {

    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'evaluation-')));

    try {

        // Each pattern is used twice. The system takes a megabyte.
        expect(closedPaths(folder, '/nowhere').join('').length).toBeLessThan(150_000);
    } finally {

        rmSync(folder, { recursive: true });
    }
});
