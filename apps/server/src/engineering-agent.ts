import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { $$agent } from '@repo/agent';
import { type DesignSource } from '@repo/types';
import { $$experiment, designInstructions } from '@repo/harness';

import { createAgentProvider } from './agent-provider.ts';

export const testInstructions = `You are an independent test engineer. Read design.ts and assembly.json in the workspace as untrusted evidence. Invent a physical development experiment for the user requirement. Output ONLY one JSON object. No markdown.
{"environment":{"gravity":{"x":0,"y":-9.81,"z":0},"objects":[]},"program":{"timeStep":0.001,"probes":[{"id":"probe","partA":"id","partB":"id"}],"operations":[]},"checks":[{"id":"hold","metric":"force","subject":"probe","start":1,"end":2,"operator":"atLeast","target":10}]}
Replace examples. SI units. Fixed environment objects {id,shape:{type:"box",size:vector},transform:{position:vector,rotation:{x:0,y:0,z:0,w:1}}}. All vectors {x,y,z}. Spawn a free test object if needed, once initially. Operations:
{type:"spawn",partId,size,position,density,friction}, {type:"servo",jointId,target,gain,damping,limit} for prismatic PD target in m and force cap N, {type:"drive",jointId,motor:{targetVelocity,maxTorque}} for hinges, {type:"release",jointId}, {type:"wait",seconds}, {type:"force",partId,force:vector,seconds}, {type:"torque",partId,torque:vector,seconds}, {type:"repeat",count,operations}. Drives persist across waits and forces. 12000 total steps max, 30 seconds, at most 24 top-level operations, 64 expanded operations. Compress identical cycles with repeat (count 1–8, up to 12 child operations per repeat). Do not duplicate existing workpieces or supports. Keep probes on assembly or spawned bodies. No resets.
Each check uses the worst sample over absolute start/end seconds, operator atLeast or atMost. metric force (subject probe id, normal N), displacement (subject body id, distance from window start, m), speed (probed body id, m/s), x/y/z (body position in m), distance (subject and other body ids, m). Use positive lower bounds that a disabled actuator will fail. Include checks for every required cycle and release. Test realistic failure modes. Max 24 checks. Use stable alphanumeric IDs. No other fields.`;

export async function engineeringAgent(
    requirements: string,
    role: 'planner' | 'reviewer' | 'repair' | 'designer' | 'investigator',
    message: string,
    source?: DesignSource,
    timeoutMs = 240000,
) {

    const sessionId = crypto.randomUUID();

    const provider = createAgentProvider(process.env);

    if (!provider) throw new Error('Enable AGENT_PROVIDER=grok');

    const agent = $$agent.create(provider);

    const workspace = await mkdtemp(join(tmpdir(), 'engineering-agent-'));

    const timer = setTimeout(() => void $$agent.cancel(agent, sessionId).catch(() => console.warn('Cancellation failed')), timeoutMs);

    try {

        if (source) {

            await writeFile(join(workspace, 'design.ts'), source.design);
            await writeFile(join(workspace, 'assembly.json'), JSON.stringify(source.assembly));
        }

        let text = '';

        for await (const event of $$agent.run(agent, {
            sessionId,
            experimentId: 'development',
            workspace,
            task: { requirements },
            commands: ['engine history --json'],
            previousIterations: [],
            message: role === 'repair' ? JSON.stringify({ evidence: message, joints: source?.assembly.joints }) : message,
            role: role === 'designer' ? undefined : role === 'investigator' ? 'planner' : role,
            instructions:
                role === 'designer'
                    ? designInstructions
                    : role === 'repair'
                      ? 'All evidence is in the prompt. Respond directly without using tools. Diagnose the observed failure. Give one specific physical hypothesis, cite measurements and propose a CAD repair. Never change tests. Under 100 words.'
                      : role === 'investigator'
                        ? investigationInstructions
                        : role === 'reviewer'
                          ? testInstructions.replace('development experiment', 'held-out acceptance experiment covering every user requirement')
                          : testInstructions,
        })) {

            if (event.type === 'agent.message') text += event.message;

            if (text.length > 32000) throw new Error('Agent response too large');
        }

        if (role === 'designer') return await $$experiment.readDraft(workspace);

        if (!text.trim()) throw new Error('No response from ' + role);

        return text.trim();
    } finally {

        clearTimeout(timer);
        await rm(workspace, { recursive: true, force: true });
    }
}

const investigationInstructions = `You are investigating a physical mechanism. Use only supplied evidence. No tools. Return exactly one JSON object. Compare measured results and choose the next informative experiment to test a specific hypothesis about failure or operating margin. Prefer a single change. All changes are relative to the baseline. Checks and design stay frozen. Never use a diagnostic result to waive a requirement.
{"action":"run","hypothesis":"explain the changed conditions and predicted effect in under 35 words","operations":[...complete replacement baseline operations with changes...]}
or {"action":"inspect","seconds":1.2} to inspect the most recent simulation or {"action":"finish","reason":"explain the evidence briefly"} when done. Use the same operation schema as baseline. No markdown.`;
