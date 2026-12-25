import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';

import { CliIdZod, type ConnectionStatus, type ProviderOption } from '@repo/types';
import { typeClass } from '@/shared/lib/size-context';
import { fontWeights } from '@/shared/lib/font-weight';
import { cn } from '@/shared/lib/utils';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { FieldError } from '@/shared/ui/field';

import { useConnect, useConnection, useToolSignIn } from '../model/connection';
import { rememberSignIn } from '../model/dialog';
import { codeProblem, currentBadge, docsLabel, isInUse, otherBadge, otherFor, toolBadge, toolState } from '../model/problems';
import { beforeUsing, ownership, problemText, terminalTitle, whileSigningIn } from '../model/words';

import { ProblemSteps, useCheckAgain } from './ProviderProblem';
import { CodeToBring, CodeToEnter } from './SignInCode';

interface ToolPanelProps {
    status: ConnectionStatus;
    option: ProviderOption;
    /** Connects it for agents of a team, so the provider in use stays. */
    team?: boolean;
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
export function ToolPanel({ status, option, team, titled = true, focus = false, onConnected, children }: ToolPanelProps) {

    const { refresh, recheck } = useConnection();

    const tool = CliIdZod.safeParse(option.id).data;

    // The status looks each time for a sign-in that the app started. What the other tools said counts for some seconds, so they are asked again.
    const { checking, check } = useCheckAgain(() => (option.canSignIn ? refresh() : recheck(tool)));

    const signIn = useToolSignIn(tool);

    const { connect, connecting, reset, problem: refused, failure } = useConnect(onConnected);

    const { state, problem } = toolState(status, option);

    const current = isInUse(status, option);

    const other = otherFor(status, option.id, { team });

    // Left out when it is for no team: a server from before teams had several AIs refuses the field.
    const use = useCallback(() => connect({ provider: option.id, ...(team ? { team } : {}) }), [connect, option.id, team]);

    // Whoever signs in from here wants to use it, so that is not asked again.
    const wanted = useRef(false);

    // The one in use works until it says otherwise. A tool that is fine may have met a problem all the same, such as a limit.
    const shown = refused ?? (current && state === 'checking' ? undefined : (problem ?? (state === 'ready' ? other?.problem : undefined)));

    // The app can sign in by itself, so the commands are only another way to the same end.
    // They stay through the whole sign-in: nothing below should move.
    const signingIn = option.canSignIn && !current && (state === 'sign-in' || state === 'waiting' || state === 'failed');

    const steps = shown?.steps.length ? shown.steps : signingIn ? (option.problem?.steps ?? []) : [];

    const start = () => {

        wanted.current = true;
        rememberSignIn(option.id, team === true);
        reset();
        signIn.start();
    };

    const open = state === 'waiting' ? status.signIn : undefined;

    // One that asks for a code stays here with its error when the code was wrong, although the sign-in is over then.
    const asksForCode = !current && state !== 'ready' && (open?.asksForCode === true || signIn.finishing || signIn.refused !== undefined);

    // The answer can come later than this page waits for it. Then the status has the reason.
    const refusedCode = signIn.refused && (open || !tool ? signIn.refused : codeProblem(status, tool));

    /** Of the part of the panel that is about the code. */
    const codeId = useId();

    const badge = current ? currentBadge(status) : other && state === 'ready' ? otherBadge(other) : toolBadge({ state, problem });

    const action = useRef<HTMLButtonElement>(null);

    const busy = signIn.starting || signIn.finishing || signIn.cancelling || connecting || checking;

    /** Whether the button was pressed with the keyboard on it. It is disabled while it works, which drops the focus. */
    const held = useRef(false);

    /** After the first check on request, its end is said also when it changed nothing. */
    const [asked, setAsked] = useState(false);

    useEffect(() => {

        if (busy || !held.current) return;
        held.current = false;
        action.current?.focus();
    }, [busy]);

    useEffect(() => {

        if (state !== 'ready' || !wanted.current) return;
        wanted.current = false;

        if (current) return;
        // What had the focus while the sign-in waited is gone. Whoever went on to something else stays there.
        held.current = document.activeElement === document.body || document.activeElement === action.current;
        use();
    }, [current, state, use]);

    const press = (work: () => void) => () => {

        held.current = document.activeElement === action.current;
        work();
    };

    // Where the name stands above, so does what the tool is.
    const intro = titled ? option.detail : current ? ownership(status) + '.' : beforeUsing(option, { team });

    const text = open ? whileSigningIn(open) : asksForCode ? 'This sign-in is over. Try again to get a new code.' : shown ? problemText(shown) : intro;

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
            {open?.code && <CodeToEnter id={codeId} code={open.code} name={option.name} />}
            {asksForCode && (
                <CodeToBring
                    id={codeId}
                    name={option.name}
                    url={open?.url}
                    busy={signIn.finishing}
                    refused={refusedCode}
                    onSubmit={(code) => {

                        // Also after a reload, or when the notice of a problem started it.
                        wanted.current = true;
                        held.current = true;
                        void signIn.finish(code);
                    }}
                />
            )}
            <div className="flex min-h-9 flex-wrap items-center gap-2">
                {open || signIn.finishing ? (
                    <>
                        {asksForCode ? (
                            <Button type="submit" form={codeId} loading={signIn.finishing}>
                                Finish signing in
                            </Button>
                        ) : (
                            <Button
                                ref={action}
                                variant={open?.code ? 'primary' : 'secondary'}
                                trailingIcon={ExternalLink}
                                nativeButton={false}
                                // The focus is here when the code shows up, and what stands above it has to be known first.
                                render={<a href={open?.url} target="_blank" rel="noopener noreferrer" aria-describedby={open?.code && codeId} />}
                            >
                                Open the sign-in page
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            loading={signIn.cancelling}
                            onClick={({ currentTarget }) => {

                                held.current = document.activeElement === currentTarget;
                                wanted.current = false;
                                signIn.cancel();
                            }}
                        >
                            Cancel
                        </Button>
                    </>
                ) : current ? null : state === 'ready' ? (
                    <Button ref={action} autoFocus={focus} loading={connecting} onClick={press(use)}>
                        {refused ? 'Try again' : (team ? 'Connect ' : 'Use ') + option.name}
                    </Button>
                ) : option.canSignIn && (state === 'sign-in' || state === 'failed') ? (
                    <Button ref={action} autoFocus={focus} loading={signIn.starting || connecting} onClick={press(start)}>
                        {state === 'failed' || signIn.refused ? 'Try again' : 'Sign in to ' + option.name}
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
                {shown?.docsUrl && !open && !asksForCode && (
                    <Button variant="ghost" trailingIcon={ExternalLink} nativeButton={false} render={<a href={shown.docsUrl} target="_blank" rel="noopener noreferrer" />}>
                        {docsLabel(shown.code)}
                    </Button>
                )}
                {children}
            </div>
            {signingIn && <ProblemSteps steps={steps} title="Or in a terminal" />}
            {error && <FieldError errors={[{ message: error }]} />}
            <span role="status" className="sr-only">
                {signIn.finishing ? 'Checking the code' : open?.code ? 'Your one-time code is ' + open.code : asked && !checking ? 'Checked. ' + badge.label : ''}
            </span>
        </section>
    );
}
