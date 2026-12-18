#!/usr/bin/env bun
import { $$cli } from './index.ts';

const { code, output } = await $$cli.run(process.argv.slice(2));

if (code === 0) console.log(output);
else console.error(output);
process.exitCode = code;
