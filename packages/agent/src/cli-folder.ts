import { chmodSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The private folders of the command line tools. The folder for temporary files itself belongs to every
// account of the computer, and a tool takes the settings it finds where it starts for those of a project.

/** The folders that are in use, so that the end of the server can remove them. */
const used = new Set<string>();

/** A new folder that only this account can open. */
export async function makeFolder(name: string) {

    // A sandbox can refuse a folder that is reached through a link, as the temporary folder of a Mac is.
    const folder = await realpath(await mkdtemp(join(tmpdir(), name + '-')));

    used.add(folder);

    return folder;
}

/** The same for a caller that cannot wait. */
export function makeFolderSync(name: string) {

    const folder = realpathSync(mkdtempSync(join(tmpdir(), name + '-')));

    used.add(folder);

    return folder;
}

/** Makes every folder in it writable. A tool can leave one that is not, and then nothing in it can be removed. */
function unlock(folder: string) {

    chmodSync(folder, 0o700);

    for (const entry of readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory()) unlock(join(folder, entry.name));
}

/** Removes a folder. Never throws, because what a tool left behind says nothing about its work. */
export async function removeFolder(folder: string) {

    const remove = () => rm(folder, { recursive: true, force: true });

    try {

        await remove().catch(() => {

            unlock(folder);

            return remove();
        });
        used.delete(folder);
    } catch {

        // The end of the server tries it once more.
    }
}

/** Removes every folder that is still in use, for a server that ends. */
export function removeFolders() {

    for (const folder of used) {

        try {

            unlock(folder);
            rmSync(folder, { recursive: true, force: true });
        } catch {

            // The system clears its folder for temporary files as well.
        }
    }
}
