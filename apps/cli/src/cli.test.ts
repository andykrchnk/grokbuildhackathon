import { test, expect } from 'bun:test';

import { $$cli } from './index.ts';

test('CLI separates help, invalid options and unavailable capabilities', async () => {

    expect((await $$cli.run(['--help'])).output).toContain('viewport focus');
    expect((await $$cli.run(['--help'])).output).toContain('bench --all --fixtures');
    expect((await $$cli.run(['build'])).code).toBe(2);
    expect((await $$cli.run(['bench', '--all'])).code).toBe(2);
    expect((await $$cli.run(['bench', 'wiper'])).code).toBe(2);
    expect((await $$cli.run(['bench', 'missing', '--fixture', 'working', '--root', 'benchmarks', '--json'])).code).toBe(2);
    expect((await $$cli.run(['bench', '--all', '--fixtures', '--fixture', 'working'])).code).toBe(2);
    expect((await $$cli.run(['bench', 'wiper', '--fixture', 'working', '--fixtures'])).code).toBe(2);

    const result = await $$cli.run(['build', '--workspace', 'experiments/demo', '--json']);

    expect(result.code).toBe(3);
    expect(JSON.parse(result.output).error).toContain('not implemented');
});
