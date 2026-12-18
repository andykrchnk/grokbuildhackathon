import { useLayoutEffect, useRef, useState } from 'react';

import { stopPrompt, useRestorePreview, useSendPrompt, useConversation } from '@/features/send-prompt';
import { useAssembly } from '@/entities/assembly';
import { fluidIcons } from '@/shared/lib/icons-fluid';
import { Tool } from '@/shared/components/tool';
import { Textarea } from '@/shared/ui/textarea';

const Stop = fluidIcons.square;

const Arrow = fluidIcons['arrow-up'];

export function AgentPanel() {

    const [value, setValue] = useState('');

    useRestorePreview();

    const model = useAssembly((state) => state.model);

    const sendPrompt = useSendPrompt();

    const { messages, busy, status, session } = useConversation();

    const log = useRef<HTMLDivElement>(null);

    const follow = useRef(true);

    useLayoutEffect(() => {

        if (follow.current && log.current && messages.length) log.current.scrollTop = log.current.scrollHeight;
    }, [messages, status]);
    function submit() {

        if (!value.trim() || busy) return;
        follow.current = true;
        sendPrompt(value.trim());
        setValue('');
    }

    return (
        <aside className="h-full border-l flex flex-col">
            <h2 className="flex items-center px-4 h-11 shrink-0">Design agent</h2>
            <div
                ref={log}
                onScroll={({ currentTarget }) => {

                    follow.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 24;
                }}
                className="flex-1 overflow-auto [scrollbar-gutter:stable] px-4 pb-4 space-y-5 leading-relaxed"
            >
                {model && !messages.length && (
                    <div className="space-y-1">
                        <h3>{model.assembly.name}</h3>
                        <p className="text-muted-foreground">{model.parts.map((part) => part.name).join(' · ')}</p>
                    </div>
                )}
                <div aria-live="polite" aria-busy={busy} className="space-y-4">
                    {messages.map(({ role, text }, i) => (
                        <p key={i} className={'whitespace-pre-wrap wrap-anywhere ' + (role === 'user' ? 'bg-hover px-3 py-2 rounded-2xl ml-6' : '')}>
                            {text}
                        </p>
                    ))}
                    {status && <p>{status}</p>}
                </div>
            </div>
            <form
                className="m-4 relative shrink-0"
                onSubmit={(event) => {

                    event.preventDefault();
                    submit();
                }}
            >
                <Textarea
                    aria-label="Prompt"
                    placeholder={model || messages.length ? 'Message the agent…' : 'Describe what you want to build…'}
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    onKeyDown={(event) => {

                        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {

                            event.preventDefault();
                            submit();
                        }
                    }}
                    className="block w-full pr-12 h-20 overflow-y-auto"
                />
                <div className="absolute right-2 bottom-2">
                    {busy ? (
                        <Tool label="Stop request" size="icon-compact" type="button" disabled={!session} onClick={stopPrompt}>
                            <Stop />
                        </Tool>
                    ) : (
                        <Tool label="Send prompt" size="icon-compact" variant={value.trim() ? 'primary' : 'ghost'} type="submit" disabled={!value.trim()}>
                            <Arrow />
                        </Tool>
                    )}
                </div>
            </form>
        </aside>
    );
}
