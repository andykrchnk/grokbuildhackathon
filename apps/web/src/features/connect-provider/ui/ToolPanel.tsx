import { useEffect, useRef, type ReactNode } from 'react';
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
 * A command line tool on this computer: where it stands, and the one thing to do next. The
 * text and the buttons keep their height, so signing in moves nothing below.
 */
export function ToolPanel({ status, option, titled = true, focus = false, onConnected, children }: ToolPanelProps) {

    const { refresh } = useConnection();

    const { checking, check } = useCheckAgain(refresh);

    const signIn = useToolSignIn(CliIdZod.safeParse(option.id).data);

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

    const shown = refused ?? problem;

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

    const text =
        state === 'waiting'
            ? 'Finish signing in in the browser tab that opened. This page goes on by itself.'
            : shown
              ? [shown.title, shown.detail].filter(Boolean).join('. ').replaceAll('..', '.')
              : option.detail;

    const error = signIn.failure ?? failure;

    return (
        <section aria-label={option.name} className="@container flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {titled && (
                        <h2 className={typeClass('subtitle')} style={{ fontVariationSettings: fontWeights.semibold }}>
                            {option.name}
                        </h2>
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
            {!signingIn && <ProblemSteps steps={steps} />}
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
                    <Button autoFocus={focus} loading={connecting} onClick={() => connect(option.id)}>
                        {refused ? 'Try again' : 'Use ' + option.name}
                    </Button>
                ) : option.canSignIn && (state === 'sign-in' || state === 'failed') ? (
                    <Button autoFocus={focus} loading={signIn.starting || connecting} onClick={start}>
                        {state === 'failed' ? 'Try again' : 'Sign in to ' + option.name}
                    </Button>
                ) : (
                    <Button autoFocus={focus} variant="secondary" loading={checking} onClick={check}>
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
        </section>
    );
}
