import type { StressReport, StressRun, StressTest } from '@repo/types';

/** Pictures weigh up to a megabyte each, so only the last ones stay. */
const PICTURES = 8;

interface Seen {
    id: string;
    /** When the newest test of the part had run at that time. A newer one is worth more than going back. */
    newest: string | undefined;
}

/**
 * What the person has seen and set up since the page was opened, so that going back to a test
 * brings back its colours and unsaved changes at once.
 */
export function createStressMemory() {

    const pictures = new Map<string, StressRun>(),
        drafts = new Map<string, StressTest>(),
        seen = new Map<string, Seen>();

    return {
        /** The answer to a saved test, unless somebody has run it again since. */
        picture(experimentId: string, report: StressReport): StressRun | null {

            const run = pictures.get(experimentId + '/' + report.id);

            return run && run.report.testedAt === report.testedAt ? { ...run, report } : null;
        },
        keepPicture(experimentId: string, run: StressRun) {

            const key = experimentId + '/' + run.report.id;

            pictures.delete(key);
            pictures.set(key, run);

            for (const old of pictures.keys()) {

                if (pictures.size <= PICTURES) break;
                pictures.delete(old);
            }
        },
        /** A setup that was changed or made up and has not run like that. */
        draft: (experimentId: string, id: string) => drafts.get(experimentId + '/' + id) ?? null,
        /** All of them for one part, oldest first. */
        draftsOf: (experimentId: string, partId: string) =>
            Array.from(drafts)
                .filter(([key, draft]) => key.startsWith(experimentId + '/') && draft.partId === partId)
                .map(([, draft]) => draft),
        keepDraft: (experimentId: string, draft: StressTest) => void drafts.set(experimentId + '/' + draft.id, draft),
        dropDraft: (experimentId: string, id: string) => void drafts.delete(experimentId + '/' + id),
        /** The test of a part that was on screen last. */
        seen: (experimentId: string, partId: string) => seen.get(experimentId + '/' + partId),
        keepSeen: (experimentId: string, partId: string, last: Seen) => void seen.set(experimentId + '/' + partId, last),
        /** A deleted test leaves nothing behind. */
        forget(experimentId: string, id: string) {

            pictures.delete(experimentId + '/' + id);
            drafts.delete(experimentId + '/' + id);
        },
        clear() {

            pictures.clear();
            drafts.clear();
            seen.clear();
        },
    };
}
