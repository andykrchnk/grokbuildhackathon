import { testSubjects, type MeasuredParts, type Objective } from '@repo/types';

// The targets of a design under the name of what they are about. "Width ≥ 138 mm" alone does
// not say whether it means the whole machine or its drum.

export interface CheckGroup {
    /** Absent where nobody knows, as for the targets of a drive. */
    about?: string;
    objectives: readonly Objective[];
}

const WHOLE = 'Whole design';

/** A part can have targets before it is there, and then its ID is all there is to name it. */
const wordsOf = (id: string) => id.replace(/[-_.]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase());

/** The part a metric is about; the whole design has none. */
function partOf(metric: string, measured?: MeasuredParts) {

    const subject = testSubjects[metric as keyof typeof testSubjects];

    if (subject === 'design') return undefined;

    return subject === 'driver' && measured?.driver ? measured.driver : measured?.part;
}

/** Whether a metric is about the same thing in two designs. The user can have asked for another part in between. */
export const isSameCheck = (metric: string, now?: MeasuredParts, before?: MeasuredParts) => partOf(metric, now) === partOf(metric, before);

/** `names` are those of the parts of the model on show, by ID. */
export function groupChecks(objectives: readonly Objective[], measured: MeasuredParts | undefined, names: ReadonlyMap<string, string>): CheckGroup[] {

    if (!measured) return [{ objectives }];

    const { part, driver } = measured;

    const nameOf = (id: string) => names.get(id) ?? wordsOf(id);

    const aboutOf = ({ metric }: Objective) => {

        const id = partOf(metric, measured);

        return id === undefined ? WHOLE : nameOf(id);
    };

    // The measured part comes first, whatever the order of the targets.
    return [nameOf(part), nameOf(driver ?? part), WHOLE]
        .filter((about, index, all) => all.indexOf(about) === index)
        .map((about) => ({ about, objectives: objectives.filter((objective) => aboutOf(objective) === about) }))
        .filter((group) => group.objectives.length > 0);
}
