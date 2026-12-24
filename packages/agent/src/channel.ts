/** Hands over what arrives from one or more places, in the order it came. For one reader. */
export function openChannel<Item>() {

    const waiting: Item[] = [];

    let wake = () => {};

    let closed = false;

    async function* read(): AsyncGenerator<Item> {

        while (true) {

            if (waiting.length) yield waiting.shift()!;
            else if (closed) return;
            else await new Promise<void>((next) => (wake = next));
        }
    }

    return {
        push(item: Item) {

            waiting.push(item);
            wake();
        },
        /** What already arrived is still handed over. */
        close() {

            closed = true;
            wake();
        },
        read,
    };
}
