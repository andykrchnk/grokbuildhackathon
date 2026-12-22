import type { TurnAddition } from './turns.ts';

export type ReplyPiece = { kind: 'text'; text: string } | { kind: 'addition'; addition: TurnAddition };

/** The reply with what the user added where the agent read it; what it has not read yet comes last. */
export function interleave(text: string, additions: readonly TurnAddition[] = []): ReplyPiece[] {

    const pieces: ReplyPiece[] = [];

    let from = 0;

    const write = (to: number) => {

        const part = text.slice(from, to);

        if (part.trim()) pieces.push({ kind: 'text', text: part });
        from = Math.max(from, to);
    };

    const place = ({ after = Infinity }: TurnAddition) => after;

    for (const addition of [...additions].sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)))) {

        write(place(addition));
        pieces.push({ kind: 'addition', addition });
    }

    write(Infinity);

    return pieces;
}
