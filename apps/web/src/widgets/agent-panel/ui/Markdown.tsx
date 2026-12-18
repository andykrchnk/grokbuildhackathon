import { parseBlocks } from '@/features/send-prompt';
import { CodeBlock } from '@/shared/ui/code-block';

import type { ReactNode } from 'react';

function inline(text: string): ReactNode[] {

    return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, index) => {

        if (part.startsWith('`') && part.endsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;

        if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;

        return part;
    });
}

export function Markdown({ text }: { text: string }) {

    const blocks = parseBlocks(text);

    return (
        <div className="typeset w-full">
            {blocks.map((block, index) => {

                if (block.type === 'code') {

                    return <CodeBlock key={index} className="not-typeset" code={block.code} language={block.language} wrap maxHeight={180} />;
                }

                if (block.type === 'heading') {

                    if (block.level === 1) return <h1 key={index}>{inline(block.text)}</h1>;

                    if (block.level === 2) return <h2 key={index}>{inline(block.text)}</h2>;

                    return <h3 key={index}>{inline(block.text)}</h3>;
                }

                if (block.type === 'list') {

                    const items = block.items.map((item, itemIndex) => <li key={itemIndex}>{inline(item)}</li>);

                    return block.ordered ? <ol key={index}>{items}</ol> : <ul key={index}>{items}</ul>;
                }

                return <p key={index}>{inline(block.text)}</p>;
            })}
        </div>
    );
}
