export type MarkdownBlock =
    | { type: 'paragraph'; text: string }
    | { type: 'heading'; level: number; text: string }
    | { type: 'list'; ordered: boolean; items: string[] }
    | { type: 'code'; language?: string; code: string };

export function parseBlocks(source: string): MarkdownBlock[] {

    const blocks: MarkdownBlock[] = [];

    const lines = source.replaceAll('\r\n', '\n').split('\n');

    let index = 0;

    while (index < lines.length) {

        const line = lines[index] ?? '';

        if (line.startsWith('```')) {

            const language = line.slice(3).trim() || undefined;

            const body: string[] = [];

            index += 1;

            while (index < lines.length && !lines[index]?.startsWith('```')) {

                body.push(lines[index] ?? '');
                index += 1;
            }

            if (index < lines.length) index += 1;
            blocks.push({ type: 'code', language, code: body.join('\n') });
            continue;
        }

        if (!line.trim()) {

            index += 1;
            continue;
        }

        const heading = /^(#{1,3})\s+(.+)$/.exec(line);

        if (heading?.[1] && heading[2]) {

            blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
            index += 1;
            continue;
        }

        const unordered = /^[-*]\s+(.+)$/.exec(line);

        const ordered = /^\d+\.\s+(.+)$/.exec(line);

        if (unordered || ordered) {

            const items: string[] = [];

            const pattern = unordered ? /^[-*]\s+(.+)$/ : /^\d+\.\s+(.+)$/;

            while (index < lines.length) {

                const item = pattern.exec(lines[index] ?? '');

                if (!item?.[1]) break;
                items.push(item[1]);
                index += 1;
            }

            blocks.push({ type: 'list', ordered: Boolean(ordered), items });
            continue;
        }

        const paragraph: string[] = [line];

        index += 1;

        while (
            index < lines.length &&
            lines[index]?.trim() &&
            !lines[index]?.startsWith('```') &&
            !/^(#{1,3})\s+/.test(lines[index] ?? '') &&
            !/^([-*]|\d+\.)\s+/.test(lines[index] ?? '')
        ) {

            paragraph.push(lines[index] ?? '');
            index += 1;
        }

        blocks.push({ type: 'paragraph', text: paragraph.join(' ') });
    }

    return blocks;
}
