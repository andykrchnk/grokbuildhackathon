import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';

import { CliIdZod, type ConnectionStatus, type ProviderOption } from '@repo/types';
import { typeClass } from '@/shared/lib/size-context';
import { fontWeights } from '@/shared/lib/font-weight';
import { cn } from '@/shared/lib/utils';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { FieldError } from '@/shared/ui/field';

import { useConnect, useConnection, useToolSignIn } from '../model/connection';
import { docsLabel, toolBadge, toolState } from '../model/problems';
import { beforeUsing, ownership, terminalTitle } from '../model/words';

import { ProblemSteps, useCheckAgain } from './ProviderProblem';

interface ToolPanelProps {
    status: ConnectionStatus;
    option: ProviderOption;
    /** Off where the name stands above it already. */
    titled?: boolean;
    /** Takes the focus when the panel opens. */
    focus?: boolean;
    onConnected?: () => void;
    children?: ReactNode;
}

/**
 * A command line tool: where it stands, and the one thing to do next. The text and the
 * buttons keep their height, so signing in moves nothing below.
 */
export function ToolPanel({ status, option, titled = true, focus = false, onConnected, children }: ToolPanelProps) {

    const { refresh, recheck } = useConnection();

    const tool = CliIdZod.safeParse(option.id).data;

    // The status looks at the sign-in of Grok Build each time. What the other tools said counts for some seconds, so they are asked again.
    const { checking, check } = useCheckAgain(() => (option.canSignIn ? refresh() : recheck(tool)));

    const signIn = useToolSignIn(tool);

    const { connect, connecting, reset, problem: refused, failure } = useConnect(onConnected);

    const { state, problem } = toolState(status, option);

    const current = status.provider === option.id && status.source === 'own' && status.ready;

    // Whoever signs in from here wants to use it, so that is not asked again.
    const wanted = useRef(false);

    useEffect(() => {

        if (state !== 'ready' || !wanted.current) return;
        wanted.current = false;

        if (!current) connect(option.id);
    }, [connect, current, option.id, state]);

    // The one in use works until it says otherwise.
    const shown = refused ?? (current && state === 'checking' ? undefined : problem);

    // The app can sign in by itself, so the commands are only another way to the same end.
    // They stay through the whole sign-in: nothing below should move.
    const signingIn = option.canSignIn && !current && (state === 'sign-in' || state === 'waiting' || state === 'failed');

    const steps = shown?.steps.length ? shown.steps : signingIn ? (option.problem?.steps ?? []) : [];

    const start = () => {

        wanted.current = true;
        reset();
        signIn.start();
    };

    const badge = current ? { label: 'In use', color: 'green' as const } : toolBadge({ state, problem });

    const action = useRef<HTMLButtonElement>(null);

    const busy = signIn.starting || connecting || checking;

    /** Whether the button was pressed with the keyboard on it. It is disabled while it works, which drops the focus. */
    const held = useRef(false);

    /** After the first check on request, its end is said also when it changed nothing. */
    const [asked, setAsked] = useState(false);

    useEffect(() => {

        if (busy || !held.current) return;
        held.current = false;
        action.current?.focus();
    }, [busy]);

    const press = (work: () => void) => () => {

        held.current = document.activeElement === action.current;
        work();
    };

    // Where the name stands above, so does what the tool is.
    const intro = titled ? option.detail : current ? ownership(status) + '.' : beforeUsing(option);

    const text =
        state === 'waiting'
            ? 'Finish signing in in the browser tab that opened. This page goes on by itself.'
            : shown
              ? [shown.title, shown.detail, shown.hint].filter(Boolean).join('. ').replaceAll('..', '.')
              : intro;

    const error = signIn.failure ?? failure;

    return (
        <section aria-label={option.name} className="@container flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {titled && (
                        <h3 className={typeClass('subtitle')} style={{ fontVariationSettings: fontWeights.semibold }}>
                            {option.name}
                        </h3>
                    )}
                    {option.recommended && (
                        <Badge size="compact" color="gray">
                            Recommended
                        </Badge>
                    )}
                    <Badge variant="dot" size="compact" color={badge.color}>
                        {badge.label}
                    </Badge>
                </div>
                <p role="status" className={cn('min-h-[3lh] text-pretty break-words text-muted-foreground @md:min-h-[2lh] @2xl:min-h-[1lh]', typeClass('body'))}>
                    {text}
                </p>
            </div>
            {!signingIn && <ProblemSteps steps={steps} title={terminalTitle(status.place)} />}
            <div className="flex min-h-9 flex-wrap items-center gap-2">
                {state === 'waiting' ? (
                    <>
                        <Button
                            variant="secondary"
                            trailingIcon={ExternalLink}
                            nativeButton={false}
                            render={<a href={status.signIn?.url} target="_blank" rel="noopener noreferrer" />}
                        >
                            Open the sign-in page
                        </Button>
                        <Button
                            variant="ghost"
                            loading={signIn.cancelling}
                            onClick={() => {

                                wanted.current = false;
                                signIn.cancel();
                            }}
                        >
                            Cancel
                        </Button>
                    </>
                ) : current ? null : state === 'ready' ? (
                    <Button ref={action} autoFocus={focus} loading={connecting} onClick={press(() => connect(option.id))}>
                        {refused ? 'Try again' : 'Use ' + option.name}
                    </Button>
                ) : option.canSignIn && (state === 'sign-in' || state === 'failed') ? (
                    <Button ref={action} autoFocus={focus} loading={signIn.starting || connecting} onClick={press(start)}>
                        {state === 'failed' ? 'Try again' : 'Sign in to ' + option.name}
                    </Button>
                ) : (
                    <Button
                        ref={action}
                        autoFocus={focus}
                        variant="secondary"
                        loading={checking}
                        onClick={press(() => {

                            // What the last try met may be solved by now.
                            reset();
                            setAsked(true);
                            check();
                        })}
                    >
                        Check again
                    </Button>
                )}
                {shown?.docsUrl && state !== 'waiting' && (
                    <Button variant="ghost" trailingIcon={ExternalLink} nativeButton={false} render={<a href={shown.docsUrl} target="_blank" rel="noopener noreferrer" />}>
                        {docsLabel(shown.code)}
                    </Button>
                )}
                {children}
            </div>
            {signingIn && <ProblemSteps steps={steps} title="Or in a terminal" />}
            {error && <FieldError errors={[{ message: error }]} />}
            <span role="status" className="sr-only">
                {asked && !checking ? 'Checked. ' + badge.label : ''}
            </span>
        </section>
    );
}
