import type { MaterialChange } from '@repo/types';

/** Later changes win, and a new material starts with its own look. */
export function mergeChanges(first: MaterialChange | null, second: MaterialChange): MaterialChange {

    return second.material ? second : { ...first, ...second };
}
