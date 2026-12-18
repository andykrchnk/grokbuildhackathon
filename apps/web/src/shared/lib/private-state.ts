// Stores holding one account's data register a reset here. Sign-out, an
// expired session and a user switch call resetPrivateState() so nothing from
// the previous account survives in memory.

const resets = new Set<() => void>();

export function registerPrivateReset(reset: () => void) {

    resets.add(reset);

    return () => void resets.delete(reset);
}

/** Runs every reset, even when one throws, then rethrows the first failure. */
export function resetPrivateState() {

    let failure: unknown;

    for (const reset of [...resets]) {

        try {

            reset();
        } catch (error) {

            failure ??= error;
        }
    }

    if (failure !== undefined) throw failure;
}
