/** Where the object that starts here ends, or -1 when it does not. */
function endOf(text: string, start: number) {

    let depth = 0;

    let quoted = false;

    for (let i = start; i < text.length; i++) {

        const sign = text[i];

        if (quoted) {

            if (sign === '\\') i++;
            else if (sign === '"') quoted = false;
        } else if (sign === '"') quoted = true;
        else if (sign === '{') depth++;
        else if (sign === '}' && --depth === 0) return i + 1;
    }

    return -1;
}

/**
 * The JSON in the answer of a model. Some say a sentence first or put a fence around it, however
 * clearly the request forbids it. So when the whole answer is no JSON, its last object counts.
 */
export function jsonIn(answer: string): unknown {

    const text = answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');

    try {

        return JSON.parse(text);
    } catch (error) {

        let found: { value: unknown } | undefined;

        for (let start = text.indexOf('{'); start >= 0;) {

            const end = endOf(text, start);

            // Cut off: whatever is complete inside of it is only a part of the answer.
            if (end < 0) throw error;

            try {

                found = { value: JSON.parse(text.slice(start, end)) };
            } catch {

                // Braces in a sentence.
            }

            start = text.indexOf('{', end);
        }

        if (!found) throw error;

        return found.value;
    }
}
