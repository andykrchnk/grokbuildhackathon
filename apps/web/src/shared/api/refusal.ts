import { z } from 'zod';

// tRPC nests its message; the other routes answer { error: 'sentence' }.
const RefusalZod = z.union([
    z.object({ error: z.string() }).transform(({ error }) => error),
    z.object({ error: z.object({ message: z.string() }) }).transform(({ error }) => error.message),
]);

const LONGEST = 300;

/** The sentence the server wrote for the person, when the answer has one. */
export async function sentenceOf(response: Response) {

    const text = RefusalZod.safeParse(await response.json().catch(() => undefined)).data?.trim();

    // A rejected shape comes as a list of schema issues, which says nothing to a person.
    return text && text.length <= LONGEST && !text.startsWith('[') ? text : undefined;
}
