import { join, resolve } from 'node:path';

import { IdentifierZod } from '@repo/types';

import { parseServerConfig } from './config.ts';
import { connectDatabase } from './db.ts';
import { $$designs } from './designs.ts';
import { createSnapshots } from './snapshots.ts';

const config = parseServerConfig(process.env);

const root = resolve(config.EXPERIMENTS_ROOT);

const database = await connectDatabase({ uri: config.MONGODB_URI, dbName: config.MONGODB_DB_NAME }).catch(() => {

    throw new Error('Could not connect to MongoDB');
});

try {

    const snapshots = createSnapshots(database.db, root);

    for (const project of await $$designs.list({ db: database.db, workspace: 'team' })) {

        if (!project.experimentId) continue;

        const id = IdentifierZod.parse(project.experimentId);

        if (await database.db.collection<{ _id: string }>('experimentHeads').findOne({ _id: id }, { projection: { _id: 1 } })) continue;

        if (!(await Bun.file(join(root, id, 'task.json')).exists())) {

            console.warn('Missing local files for project', project.id);
            continue;
        }

        try {

            await snapshots.save(id);
            console.log('Saved project', project.id);
        } catch (error) {

            console.error('Failed to import project', project.id, error instanceof Error ? error.name : 'unknown');
            process.exitCode = 1;
        }
    }
} finally {

    await database.close();
}
