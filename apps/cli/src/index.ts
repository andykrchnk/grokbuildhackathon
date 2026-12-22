import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname, basename, join } from 'node:path';
import { parseArgs } from 'node:util';

import { $$experiment, $$harness, $$viewport, type Viewport, type DesignSandbox, type EngineeringRuntime } from '@repo/harness';
import { DesignFormatError, ExperimentInputZod, IdentifierZod, NotImplementedError, SimulationConfigZod } from '@repo/types';

const commands = [
    'init --input <experiment.json>',
    'build',
    'inspect',
    'simulate --input <config.json>',
    'evaluate --iteration <id>',
    'iterate --input <config.json>',
    'history',
    'export --format step|stl [--output <file>]',
    'viewport focus <partId>',
    'viewport highlight <partId>',
];

const usage = 'engine <command> --workspace <experiment-directory> [--json]';

interface Dependencies {
    runtime?: EngineeringRuntime;
    sandbox?: DesignSandbox;
    send?: Viewport['send'];
}
class UsageError extends Error {}
function required(value: string | undefined, name: string) {

    if (!value) throw new UsageError('Missing ' + name);

    return value;
}

async function load(path: string | undefined): Promise<unknown> {

    const data = await readFile(required(path, '--input'), 'utf8');

    try {

        return JSON.parse(data);
    } catch {

        throw new UsageError('Invalid JSON input');
    }
}

async function execute(args: string[], dependencies: Dependencies) {

    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            workspace: { type: 'string' },
            json: { type: 'boolean' },
            input: { type: 'string' },
            iteration: { type: 'string' },
            format: { type: 'string' },
            output: { type: 'string' },
            help: { type: 'boolean', short: 'h' },
        },
    });

    const [command, action, id] = positionals;

    if (values.help || !command || command === 'help') return { usage, commands };

    if (!commands.some((line) => line.split(' ')[0] === command) || positionals.length > (command === 'viewport' ? 3 : 1))
        throw new UsageError('Unknown command or arguments. Run engine --help');

    const dir = resolve(required(values.workspace, '--workspace'));

    const context = { root: dirname(dir), experimentId: IdentifierZod.parse(basename(dir)), runtime: dependencies.runtime ?? null };

    switch (command) {
        case 'init':
            return $$experiment.create(context, ExperimentInputZod.parse(await load(values.input)));
        case 'history':
            return $$experiment.getIterations(context);
        case 'build':
            return $$harness.build(context, dependencies.sandbox);
        case 'inspect':
            return $$harness.inspect(context, dependencies.sandbox);
        case 'simulate':
            return $$harness.simulate(context, SimulationConfigZod.parse(await load(values.input)), { sandbox: dependencies.sandbox });
        case 'evaluate':
            return $$harness.evaluate(context, IdentifierZod.parse(required(values.iteration, '--iteration')));
        case 'iterate':
            return $$harness.runIteration(context, SimulationConfigZod.parse(await load(values.input)), dependencies.sandbox);
        case 'export': {

            const format = values.format;

            if (format !== 'step' && format !== 'stl') throw new UsageError('Expected --format step or stl');

            const { mediaType, bytes } = await $$harness.exportDesign(context, format, dependencies.sandbox);

            // Defaults to export.<format> beside the experiment's files.
            const path = values.output ? resolve(values.output) : join(dir, 'export.' + format);

            await writeFile(path, bytes);

            return { path, mediaType, sizeBytes: bytes.byteLength };
        }

        case 'viewport': {

            const partId = IdentifierZod.parse(required(id, 'part ID'));

            const viewport = {
                experimentId: context.experimentId,
                send:
                    dependencies.send ??
                    (async () => {

                        throw new NotImplementedError('Viewport transport');
                    }),
            };

            if (action === 'focus') return $$viewport.focus(viewport, partId);

            if (action === 'highlight') return $$viewport.highlight(viewport, [partId]);
            throw new UsageError('Expected focus or highlight');
        }

        default:
            throw new UsageError('Unknown command');
    }
}

async function run(args: string[], dependencies: Dependencies = {}) {

    const json = args.includes('--json');

    try {

        const result = await execute(args, dependencies);

        const output = !json && result && 'usage' in result ? [usage, ...commands].join('\n') : JSON.stringify(result ?? null, null, json ? 0 : 2);

        return { code: 0, output };
    } catch (error) {

        const invalid =
            error instanceof UsageError || (error instanceof Error && (error.name === 'ZodError' || ('code' in error && String(error.code).startsWith('ERR_PARSE_ARGS'))));

        const code = error instanceof NotImplementedError ? 3 : invalid ? 2 : 1;

        const message =
            error instanceof DesignFormatError || error instanceof UsageError || error instanceof NotImplementedError
                ? error.message
                : invalid
                  ? 'Invalid command options or input schema'
                  : 'Workspace operation failed. Check the directory and input files.';

        return { code, output: json ? JSON.stringify({ error: message, code }) : message };
    }
}

export const $$cli = { run, commands } as const;
