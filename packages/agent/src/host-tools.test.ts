import { expect, test } from 'bun:test';

import type { AgentRequest } from '@repo/types';

import { $$agent, type AgentProvider, type HostTool } from './index.ts';

const request: AgentRequest = {
    sessionId: crypto.randomUUID(),
    experimentId: crypto.randomUUID(),
    workspace: '/tmp',
    task: { requirements: 'Spin a wheel' },
    previousIterations: [],
    instructions: 'Design it.',
    commands: ['engine history --json'],
};

const tool = (name: string): HostTool => ({ name, description: 'Test tool', inputSchema: { type: 'object', properties: {} }, run: async () => ({ text: 'ok' }) });

function recorder() {

    const seen: (readonly HostTool[] | undefined)[] = [];

    const provider: AgentProvider = {
        hostTools: true,
        async *run(_request, tools) {

            seen.push(tools);
        },
        cancel: async () => {},
    };

    return { agent: $$agent.create(provider), seen };
}

async function drain(events: AsyncIterable<unknown>) {

    for await (const _ of events);
}

test('host tools reach the provider unchanged', async () => {

    const { agent, seen } = recorder();

    const tools = [tool('check_design'), tool('run_simulation')];

    await drain($$agent.run(agent, request, tools));

    expect(seen).toEqual([tools]);
});

test('host tools cannot shadow built-in tools or repeat a name', async () => {

    const { agent, seen } = recorder();

    for (const tools of [[tool('Write')], [tool('run simulation')], [tool('check_design'), tool('check_design')], [tool('../escape')]])
        await expect(drain($$agent.run(agent, request, tools))).rejects.toThrow('Invalid host tool');

    expect(seen).toEqual([]);
});
