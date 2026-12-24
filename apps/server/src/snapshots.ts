import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';

import { GridFSBucket, ObjectId, type Db } from 'mongodb';
import { z } from 'zod';

import { $$experiment } from '@repo/harness';
import { IdentifierZod, type Experiment } from '@repo/types';

import { $$designs } from './designs.ts';

const compress = promisify(gzip);

const decompress = promisify(gunzip);

const limit = 256 * 1024 * 1024;

const allowed =
    /^(?:(?:task|environment|objectives|tests|terrain|preview|stress|unread)\.json|checks\/[1-9]\d*\.json|workspace\/(?:design\.ts|assembly\.json)|reviews\/[a-f0-9-]+\.png|versions\/\d{13}-[a-f0-9-]{36}\.json\.gz|iterations\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/(?:(?:assembly|iteration|simulation|evaluation)\.json|(?:assembly|simulation)\.json\.gz|source\/(?:design\.ts|assembly\.json)))$/;

const archive = z.object({ id: IdentifierZod, files: z.array(z.tuple([z.string().regex(allowed), z.string()])) });

// Beside the files of an experiment: which stored version they came from or were saved as.
// A restarted server goes on with them instead of downloading the same version again.
const MARK = '.version';

const RESTORED = '.restore-';

const BUCKET = 'experimentSnapshots';

/** How many versions of a design of an account stay stored. A server may still be reading the one before the newest. */
const KEPT_VERSIONS = 2;

const MarkZod = z.object({ version: z.string().regex(/^[a-f0-9]{24}$/), hash: z.string() });

interface Location {
    root: string;
    version?: ObjectId;
    /** Fingerprint of the content of `version`, so a run that changed nothing uploads nothing. */
    hash?: string;
}

const fingerprint = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

async function readMark(root: string, id: string): Promise<Location> {

    try {

        const { version, hash } = MarkZod.parse(JSON.parse(await readFile(join(root, id, MARK), 'utf8')));

        return { root, version: new ObjectId(version), hash };
    } catch {

        return { root };
    }
}

async function writeMark({ root, version, hash }: Required<Location>, id: string) {

    await writeFile(join(root, id, MARK), JSON.stringify({ version: version.toHexString(), hash }));
}

async function pack(root: string, id: string) {

    const dir = join(root, id);

    const files: [string, string][] = [];

    let size = 0;

    async function collect(relative: string) {

        const path = join(dir, relative);

        if (!(await lstat(path)).isDirectory()) throw new Error('Invalid experiment directory');

        const entries = await readdir(path, { withFileTypes: true });

        // The same files must always give the same fingerprint.
        for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {

            const name = join(relative, entry.name);

            if (entry.isDirectory() && /^(?:workspace|checks|reviews|versions|iterations(?:\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}(?:\/source)?)?)$/.test(name)) {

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

    return { bytes: await compress(bytes), hash: fingerprint(bytes) };
}

export function createSnapshots(db: Db, root: string) {

    const bucket = new GridFSBucket(db, { bucketName: BUCKET });

    const versions = db.collection<{ _id: ObjectId; filename: string; length: number; uploadDate: Date }>(BUCKET + '.files');

    const pieces = db.collection<{ files_id: ObjectId }>(BUCKET + '.chunks');

    const heads = db.collection<{ _id: string; version: ObjectId; experiment: Experiment; removedAt?: Date }>('experimentHeads');

    const cache = new Map<string, Location>();

    const downloads = new Map<string, Promise<Location>>();

    /** The last queued save of each experiment; saves of one experiment never overlap. */
    const saves = new Map<string, Promise<unknown>>();

    const waiting = new Set<string>();

    /** Experiments that are gone for good. A run that ends late must not store one again. */
    const erased = new Set<string>();

    /** Every folder with experiments: the store itself and the copies restored into it. */
    async function folders() {

        const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {

            if (error.code === 'ENOENT') return [];
            throw error;
        });

        return [root, ...entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(RESTORED)).map((entry) => join(root, entry.name))];
    }

    /** The files an earlier process of this server already has for a stored version. */
    async function adopt(id: string, version: ObjectId) {

        for (const folder of await folders()) {

            const location = await readMark(folder, id);

            if (location.version?.equals(version)) return location;
        }
    }

    async function restore(id: string, version: ObjectId) {

        const chunks: Buffer[] = [];

        let size = 0;

        for await (const chunk of bucket.openDownloadStream(version)) {

            if (!Buffer.isBuffer(chunk) || (size += chunk.length) > limit) throw new Error('Invalid snapshot');
            chunks.push(chunk);
        }

        const content = await decompress(Buffer.concat(chunks), { maxOutputLength: limit });

        const data = archive.parse(JSON.parse(content.toString()));

        if (data.id !== id) throw new Error('Snapshot belongs to another experiment');
        await mkdir(root, { recursive: true });

        const staging = await mkdtemp(join(root, RESTORED));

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

            const location = { root: staging, version, hash: fingerprint(content) };

            await writeMark(location, id);

            return location;
        } catch (error) {

            await rm(staging, { recursive: true, force: true });
            throw error;
        }
    }

    async function open(id: string): Promise<Location> {

        IdentifierZod.parse(id);

        // A save on its way may be about to publish the files that are already here.
        await saves.get(id);

        const head = await heads.findOne({ _id: id }, { projection: { version: 1, removedAt: 1 } });

        if (head?.removedAt || erased.has(id)) throw Object.assign(new Error('Experiment was removed'), { code: 'ENOENT' });

        if (!head) return { root };

        const version = z.instanceof(ObjectId).parse(head.version);

        const local = cache.get(id);

        if (local?.version?.equals(version)) return local;

        const key = id + ' ' + version.toHexString();

        const loading =
            downloads.get(key) ??
            adopt(id, version)
                .then((known) => known ?? restore(id, version))
                .then((location) => {

                    cache.set(id, location);

                    return location;
                })
                .finally(() => downloads.delete(key));

        downloads.set(key, loading);

        return loading;
    }

    function enqueue(id: string, work: () => Promise<void>) {

        const result = (saves.get(id) ?? Promise.resolve()).then(work);

        const settled: Promise<unknown> = result
            .catch(() => {})
            .then(() => {

                if (saves.get(id) === settled) saves.delete(id);
            });

        saves.set(id, settled);

        return result;
    }

    /** Stores the files of an experiment as its newest version; fails when another server stored one meanwhile. */
    function save(id: string, location: Location = { root }) {

        return enqueue(id, () => write(id, location));
    }

    /** Stores a small change without making anyone wait. The files stay here, so a failed upload is made up by the next save. */
    function saveSoon(id: string, location: Location) {

        if (waiting.has(id)) return;
        waiting.add(id);

        void enqueue(id, () => {

            waiting.delete(id);

            return write(id, location);
        }).catch((error: unknown) => console.error('Could not store an experiment', error instanceof Error ? error.message : 'unknown error'));
    }

    /** The stored versions of an experiment, newest first. */
    async function versionsOf(id: string) {

        const found = await versions
            .find({ filename: id }, { projection: { _id: 1 } })
            .sort({ uploadDate: -1, _id: -1 })
            .toArray();

        return found.map(({ _id }) => _id);
    }

    /** Deletes stored versions for good. Their pieces go first: once the version is gone nobody could find them. */
    async function drop(ids: ObjectId[]) {

        if (!ids.length) return;

        await pieces.deleteMany({ files_id: { $in: ids } });
        await versions.deleteMany({ _id: { $in: ids } });
    }

    /** Keeps the storage of an account from growing with every run. What the team shares keeps all its versions. */
    async function prune(id: string, newest: ObjectId) {

        const design = await $$designs.ownerOf({ db, experimentId: id });

        if (!design?.workspace) return;

        const stored = await versionsOf(id);

        const position = stored.findIndex((version) => version.equals(newest));

        // One stored after ours may be about to become the newest on another server.
        if (position >= 0) await drop(stored.slice(position + KEPT_VERSIONS));
    }

    async function write(id: string, target: Location) {

        IdentifierZod.parse(id);

        if (erased.has(id)) throw new Error('Experiment was erased');

        // Everything saved from the same folder descends from the version saved there last.
        const known = cache.get(id);

        const location = known?.root === target.root ? known : target;

        const experiment = await $$experiment.get({ root: location.root, experimentId: id });

        const { bytes, hash } = await pack(location.root, id);

        if (location.version && location.hash === hash) {

            if (!(await heads.findOne({ _id: id, version: location.version }, { projection: { _id: 1 } }))) throw new Error('Experiment changed on another server');

            return;
        }

        const stream = bucket.openUploadStream(id);

        try {

            await new Promise<void>((resolve, reject) => {

                stream.once('error', reject);
                stream.once('finish', resolve);
                stream.end(bytes);
            });
        } catch (error) {

            await drop([stream.id]).catch(() => undefined);
            throw error;
        }

        // Publish only complete uploads. A stale server must never replace a newer run.
        const value = { version: stream.id, experiment };

        if (location.version) {

            const result = await heads.updateOne({ _id: id, version: location.version }, { $set: value });

            if (!result.matchedCount) throw new Error('Experiment changed on another server');
        } else await heads.insertOne({ _id: id, ...value });

        const saved = { root: location.root, version: stream.id, hash };

        cache.set(id, saved);
        await writeMark(saved, id);
        // The new version is safe. What is left over now goes with the next save.
        await prune(id, stream.id).catch((error: unknown) => console.error('Could not delete old versions', error instanceof Error ? error.message : 'unknown error'));
    }

    /** Makes a removed experiment unreachable on every server; its versions stay stored. */
    async function hide(id: string) {

        await saves.get(id);
        await heads.updateOne({ _id: id }, { $set: { removedAt: new Date() } });
        cache.delete(id);
    }

    async function show(id: string) {

        await heads.updateOne({ _id: id }, { $unset: { removedAt: '' } });
    }

    /** Keeps and stores the drafts of runs that a stopped server left behind. Call it before any session starts. */
    async function recoverDrafts() {

        const recovered: string[] = [];

        for (const folder of await folders()) {

            for (const id of await $$experiment.recoverDrafts({ root: folder })) {

                recovered.push(id);

                // When another server went on with the design meanwhile, its version stays the newest.
                await save(id, await readMark(folder, id)).catch((error: unknown) =>
                    console.error('Could not store a recovered draft', error instanceof Error ? error.message : 'unknown error'),
                );
            }
        }

        return recovered;
    }

    /**
     * Erases an experiment for good, a removed one too: every stored version and the copies restored here.
     * Waits for a save on its way and refuses later ones. Can be called again when it failed. The files in
     * the store itself belong to the harness.
     */
    function erase(id: string) {

        IdentifierZod.parse(id);
        erased.add(id);

        return enqueue(id, async () => {

            await heads.deleteOne({ _id: id });
            await drop(await versionsOf(id));

            // Without its version a download that had begun fails, or it has made its folder by now.
            await Promise.allSettled([...downloads].filter(([key]) => key.startsWith(id + ' ')).map(([, loading]) => loading));

            // Every such folder was made for one experiment.
            for (const folder of (await folders()).slice(1)) if ((await readdir(folder)).includes(id)) await rm(folder, { recursive: true, force: true });

            cache.delete(id);
        });
    }

    /** How many bytes an experiment takes here: all its stored versions and the copies restored from them. */
    async function sizeOf(id: string) {

        const stored = await versions.find({ filename: id }, { projection: { length: 1 } }).toArray();

        const copies = await Promise.all((await folders()).slice(1).map((folder) => $$experiment.sizeOf({ root: folder, experimentId: id })));

        return [...stored.map(({ length }) => length), ...copies].reduce((total, size) => total + size, 0);
    }

    return { open, save, saveSoon, hide, show, erase, sizeOf, recoverDrafts };
}

export type Snapshots = ReturnType<typeof createSnapshots>;
