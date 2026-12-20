import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';

import { GridFSBucket, ObjectId, type Db } from 'mongodb';
import { z } from 'zod';

import { $$experiment } from '@repo/harness';
import { ExperimentZod, IdentifierZod, type Experiment } from '@repo/types';

const compress = promisify(gzip);

const decompress = promisify(gunzip);

const limit = 256 * 1024 * 1024;

const allowed =
    /^(?:(?:task|environment|objectives|tests|terrain|preview)\.json|unreviewed-[a-f0-9-]{36}\/(?:compiled\.json|design\.ts|assembly\.json)|workspace\/(?:design\.ts|assembly\.json)|reviews\/[a-f0-9-]+\.png|iterations\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/(?:(?:assembly|iteration|simulation|evaluation)\.json|source\/(?:design\.ts|assembly\.json)))$/;

const archive = z.object({ id: IdentifierZod, files: z.array(z.tuple([z.string().regex(allowed), z.string()])) });

interface Location {
    root: string;
    version?: ObjectId;
}

async function pack(root: string, id: string) {

    const dir = join(root, id);

    const files: [string, string][] = [];

    let size = 0;

    async function collect(relative: string) {

        const path = join(dir, relative);

        if (!(await lstat(path)).isDirectory()) throw new Error('Invalid experiment directory');

        for (const entry of await readdir(path, { withFileTypes: true })) {

            const name = join(relative, entry.name);

            if (entry.isDirectory() && /^(?:workspace|reviews|unreviewed-[a-f0-9-]{36}|iterations(?:\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}(?:\/source)?)?)$/.test(name)) {

                await collect(name);
            } else if (allowed.test(name)) {

                const stat = await lstat(join(dir, name));

                if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid experiment file');
                size += stat.size;

                if (size > limit) throw new Error('Experiment too large');
                files.push([name, (await readFile(join(dir, name))).toString('base64')]);
            }
        }
    }

    await collect('');

    const bytes = Buffer.from(JSON.stringify({ id, files }));

    if (bytes.length > limit) throw new Error('Experiment too large');

    return compress(bytes);
}

export function createSnapshots(db: Db, root: string) {

    const bucket = new GridFSBucket(db, { bucketName: 'experimentSnapshots' });

    const heads = db.collection<{ _id: string; version: ObjectId; experiment: Experiment }>('experimentHeads');

    const cache = new Map<string, Location>();

    const downloads = new Map<string, Promise<Location>>();

    async function restore(id: string, version: ObjectId) {

        const chunks: Buffer[] = [];

        let size = 0;

        for await (const chunk of bucket.openDownloadStream(version)) {

            if (!Buffer.isBuffer(chunk) || (size += chunk.length) > limit) throw new Error('Invalid snapshot');
            chunks.push(chunk);
        }

        const data = archive.parse(JSON.parse((await decompress(Buffer.concat(chunks), { maxOutputLength: limit })).toString()));

        if (data.id !== id) throw new Error('Snapshot belongs to another experiment');
        await mkdir(root, { recursive: true });

        const staging = await mkdtemp(join(root, '.restore-'));

        const dir = join(staging, id);

        try {

            for (const folder of ['workspace', 'iterations']) await mkdir(join(dir, folder), { recursive: true });

            for (const [name, content] of data.files) {

                const path = join(dir, name);

                await mkdir(dirname(path), { recursive: true });

                const editable = name.startsWith('workspace/') || name === 'preview.json';

                await writeFile(path, Buffer.from(content, 'base64'), { flag: 'wx', mode: editable ? 0o600 : 0o400 });

                if (name.endsWith('/iteration.json')) await mkdir(join(dirname(path), 'artifacts'), { recursive: true });
            }

            const target = { root: staging, experimentId: id };

            await $$experiment.get(target);
            await $$experiment.getIterations(target);

            return { root: staging, version };
        } catch (error) {

            await rm(staging, { recursive: true, force: true });
            throw error;
        }
    }

    async function open(id: string): Promise<Location> {

        IdentifierZod.parse(id);

        const head = await heads.findOne({ _id: id }, { projection: { version: 1 } });

        if (!head) return { root };

        const version = z.instanceof(ObjectId).parse(head.version);

        const local = cache.get(id);

        if (local?.version?.equals(version)) return local;

        const location = await restore(id, version);

        cache.set(id, location);

        return location;
    }

    async function save(id: string, location: Location = { root }) {

        IdentifierZod.parse(id);

        const experiment = await $$experiment.get({ root: location.root, experimentId: id });

        const bytes = await pack(location.root, id);

        const stream = bucket.openUploadStream(id);

        await new Promise<void>((resolve, reject) => {

            stream.once('error', reject);
            stream.once('finish', resolve);
            stream.end(bytes);
        });

        // Publish only complete uploads. A stale server must never replace a newer run.
        const value = { version: stream.id, experiment };

        if (location.version) {

            const result = await heads.updateOne({ _id: id, version: location.version }, { $set: value });

            if (!result.matchedCount) throw new Error('Experiment changed on another server');
        } else await heads.insertOne({ _id: id, ...value });
        cache.set(id, { root: location.root, version: stream.id });
    }

    async function list() {

        const experiments = new Map((await $$experiment.list({ root })).map((item) => [item.id, item]));

        for await (const head of heads.find()) experiments.set(head._id, ExperimentZod.parse(head.experiment));

        return [...experiments.values()];
    }

    return { open, save, list };
}

export type Snapshots = ReturnType<typeof createSnapshots>;
