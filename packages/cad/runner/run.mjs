// Container entry point only. Never import generated code into the application process.
import { createRequire } from 'node:module';
import { writeFile } from 'node:fs/promises';
import { setOC } from 'replicad';

const init = createRequire(import.meta.url)('replicad-opencascadejs');
setOC(await (init.default ?? init)());
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
if (!chunks.length) process.exit(0);
const { design, keys } = JSON.parse(Buffer.concat(chunks).toString());
await writeFile('./work/design.ts', design, { flag: 'wx' });
const module = await import('./work/design.ts');
const solids = module.design();
const meshes = keys.map((key) => {
    const { vertices, triangles } = solids[key].mesh({ tolerance: 0.1, angularTolerance: 0.18 });
    return { vertices, triangles };
});
process.stdout.write(JSON.stringify(meshes));
