import { useLayoutEffect, useRef, useState } from 'react';

import { sendPrompt, useConversation } from '@/features/send-prompt';
import { iterations, duration, useSimulation } from '@/entities/simulation';
import { fluidIcons } from '@/shared/lib/icons-fluid';
import { Tool } from '@/shared/components/tool';
import { Textarea } from '@/shared/ui/textarea';

const Arrow = fluidIcons['arrow-up'];

export function AgentPanel() {

    const [value, setValue] = useState('');

    const { messages, busy } = useConversation();

    const current = useSimulation((state) => iterations[state.iteration]);

    const log = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {

        if (log.current && messages.length) log.current.scrollTop = log.current.scrollHeight;
    }, [messages]);
    function submit() {

        if (!value.trim() || busy) return;
        sendPrompt(value);
        setValue('');
    }

    return (
        <aside className="h-full border-l flex flex-col">
            <h2 className="flex items-center px-4 h-11 shrink-0">Design agent</h2>
            <div ref={log} className="flex-1 overflow-auto [scrollbar-gutter:stable] px-4 pb-4 space-y-5 leading-relaxed">
                <p className="bg-hover rounded-2xl px-3 py-2 ml-6">Design a lightweight 2:1 reducer on a single plate.</p>
                <div className="space-y-2">
                    <p className="text-caption text-muted-foreground">Motion study complete · {duration} s preview</p>
                    <p>The 16-tooth pinion drives a 32-tooth gear. The output turns at half the input speed in the opposite direction.</p>
                </div>
                <div className="space-y-1">
                    <h3>{current.name}</h3>
                    <p className="text-muted-foreground">{current.summary}</p>
                </div>
                <div aria-live="polite" className="space-y-4">
                    {messages.map(({ role, text }, i) => (
                        <p key={i} className={'whitespace-pre-wrap wrap-anywhere ' + (role === 'user' ? 'bg-hover px-3 py-2 rounded-2xl ml-6' : '')}>
                            {text}
                        </p>
                    ))}
                    {busy && <p>Reviewing assembly…</p>}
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
                    placeholder="Message the agent…"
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
                    <Tool label="Send prompt" size="icon-compact" variant={value.trim() ? 'primary' : 'ghost'} type="submit" disabled={!value.trim() || busy}>
                        <Arrow />
                    </Tool>
                </div>
            </form>
        </aside>
    );
}
