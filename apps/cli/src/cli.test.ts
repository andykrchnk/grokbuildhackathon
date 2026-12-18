import { test, expect } from 'bun:test';

import { $$cli } from './index.ts';

test('CLI separates help, invalid options and unavailable capabilities', async () => {

    expect((await $$cli.run(['--help'])).output).toContain('viewport focus');
    expect((await $$cli.run(['build'])).code).toBe(2);

    const result = await $$cli.run(['build', '--workspace', 'experiments/demo', '--json']);

    expect(result.code).toBe(3);
    expect(JSON.parse(result.output).error).toContain('not implemented');
});
