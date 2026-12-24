/**
 * A signal that aborts after the given time, or together with one of the others.
 *
 * Bun 1.3.14 forgets a plain `AbortSignal.timeout` once somebody has stopped listening to it, so the limit of a
 * question that is asked in two steps or tried twice never comes. Combined with `any` it always does.
 */
export const timeLimit = (ms: number, ...others: readonly (AbortSignal | undefined)[]) =>
    AbortSignal.any([AbortSignal.timeout(ms), ...others.filter((signal) => signal !== undefined)]);
