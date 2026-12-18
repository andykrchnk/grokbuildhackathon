import { useLayoutEffect, useRef, useState } from 'react';
import { CircleAlert, KeyRound } from 'lucide-react';

import { stopPrompt, useAgentAuth, useRestorePreview, useSendPrompt, useConversation } from '@/features/send-prompt';
import { useAssembly } from '@/entities/assembly';
import { fluidIcons } from '@/shared/lib/icons-fluid';
import { cn } from '@/shared/lib/utils';
import { Tool } from '@/shared/components/tool';
import { Button } from '@/shared/ui/button';
import { Textarea } from '@/shared/ui/textarea';

const Stop = fluidIcons.square;

const Arrow = fluidIcons['arrow-up'];

function AgentSetup({ auth }: { auth: ReturnType<typeof useAgentAuth> }) {

    const blocker = auth.blocker;

    if (!blocker && !auth.error) return null;

    const title = blocker?.title ?? 'Grok chat is unavailable';
    const detail = blocker?.detail ?? auth.error;
    const canAuthorize = blocker?.code === 'not_signed_in';
    const tone = blocker?.code === 'not_signed_in' ? 'border bg-hover' : 'border border-danger/30 bg-danger/8';

    return (
        <div className={cn('flex flex-col gap-3 rounded-2xl px-3 py-3', tone)}>
            <div className="flex flex-col gap-1">
                <p className={cn('font-medium', blocker?.code !== 'not_signed_in' && 'text-danger')}>{title}</p>
                <p className={cn('text-pretty', blocker?.code === 'not_signed_in' ? 'text-muted-foreground' : 'text-danger/90')}>{detail}</p>
            </div>
            {blocker?.steps && blocker.steps.length > 0 && (
                <ol className="list-decimal space-y-1.5 pl-4 text-pretty text-muted-foreground">
                    {blocker.steps.map((step) => (
                        <li key={step}>
                            <code className="whitespace-pre-wrap break-all rounded bg-active/60 px-1 py-0.5 font-mono text-caption text-foreground">{step}</code>
                        </li>
                    ))}
                </ol>
            )}
            {blocker?.docsUrl && (
                <a
                    href={blocker.docsUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="text-caption text-fluid-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring)"
                >
                    Open Grok Build CLI install docs
                </a>
            )}
            {canAuthorize && (
                <Button type="button" variant="primary" size="default" leadingIcon={KeyRound} disabled={auth.connecting} aria-busy={auth.connecting || undefined} onClick={auth.connect}>
                    {auth.waiting ? 'Waiting for sign-in…' : auth.connecting ? 'Opening sign-in…' : 'Authorize Grok CLI'}
                </Button>
            )}
            {auth.error && blocker?.code !== 'cli_missing' && blocker?.code !== 'provider_disabled' && (
                <p role="alert" className="flex gap-2 text-danger">
                    <CircleAlert className="mt-0.5 size-4 shrink-0" />
                    <span className="text-pretty">{auth.error}</span>
                </p>
            )}
            {auth.waiting && canAuthorize && !auth.error && <p className="text-caption text-muted-foreground">Finish sign-in in the browser, then return here.</p>}
            {(blocker?.code === 'cli_missing' || blocker?.code === 'provider_disabled') && (
                <Button type="button" variant="secondary" size="default" onClick={() => void auth.refresh()}>
                    Check again
                </Button>
            )}
        </div>
    );
}

export function AgentPanel() {

    const [value, setValue] = useState('');

    useRestorePreview();

    const model = useAssembly((state) => state.model);

    const sendPrompt = useSendPrompt();

    const auth = useAgentAuth();

    const { messages, busy, status, session } = useConversation();

    const log = useRef<HTMLDivElement>(null);

    const follow = useRef(true);

    const blocked = auth.blocked;

    useLayoutEffect(() => {

        if (follow.current && log.current && messages.length) log.current.scrollTop = log.current.scrollHeight;
    }, [messages, status]);

    function submit() {

        if (auth.needsLogin) {

            auth.connect();
            return;
        }

        if (blocked || !value.trim() || busy) return;
        follow.current = true;
        sendPrompt(value.trim());
        setValue('');
    }

    const placeholder = blocked
        ? auth.blocker?.code === 'cli_missing'
            ? 'Install Grok CLI to start…'
            : auth.blocker?.code === 'provider_disabled'
              ? 'Enable the Grok provider to start…'
              : auth.needsLogin
                ? 'Authorize Grok CLI to start…'
                : 'Grok chat is unavailable…'
        : model || messages.length
          ? 'Message the agent…'
          : 'Describe what you want to build…';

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
                <AgentSetup auth={auth} />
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
                    placeholder={placeholder}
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
                        <Tool
                            label="Send prompt"
                            size="icon-compact"
                            variant={value.trim() || auth.needsLogin ? 'primary' : 'ghost'}
                            type="submit"
                            disabled={!auth.needsLogin && (blocked || !value.trim())}
                        >
                            <Arrow />
                        </Tool>
                    )}
                </div>
            </form>
        </aside>
    );
}
