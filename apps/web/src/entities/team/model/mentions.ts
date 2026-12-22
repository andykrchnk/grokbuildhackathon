// Agents write part IDs and names in their notes. The ones in the open model become links.

export interface NamedPart {
    id: string;
    name: string;
}

export type Segment = string | { text: string; id: string };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Splits a note at the parts it names. IDs and one-word names must match exactly, since
 * "base" is also a word; a name of several words may differ in case. "leg" is not found
 * in "leg-1", and the longest name wins.
 */
export function mentionFinder(parts: readonly NamedPart[]): (text: string) => Segment[] {

    const exact = new Map<string, string>();

    const loose = new Map<string, string>();

    for (const { id, name } of parts) {

        exact.set(id, id);

        if (/[\s_-]/.test(name)) loose.set(name.toLowerCase(), id);
        else if (!exact.has(name)) exact.set(name, id);
    }

    const terms = [...exact.keys(), ...loose.keys()].filter(Boolean).sort((a, b) => b.length - a.length);

    if (terms.length === 0) return (text) => [text];

    const pattern = new RegExp('(?<![\\w-])(?:' + terms.map(escape).join('|') + ')(?![\\w-])', 'gi');

    return (text) => {

        const segments: Segment[] = [];

        let from = 0;

        for (const match of text.matchAll(pattern)) {

            const id = exact.get(match[0]) ?? loose.get(match[0].toLowerCase());

            if (!id) continue;

            if (match.index > from) segments.push(text.slice(from, match.index));
            segments.push({ text: match[0], id });
            from = match.index + match[0].length;
        }

        if (from < text.length) segments.push(text.slice(from));

        return segments;
    };
}
