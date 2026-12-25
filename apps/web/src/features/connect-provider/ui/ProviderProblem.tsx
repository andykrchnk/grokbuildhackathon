import { useState } from 'react';
import { ArrowRight, ExternalLink } from 'lucide-react';

import type { AgentProblem, ConnectionStatus, SignIn } from '@repo/types';
import { env } from '@/shared/config/env';
import { CodeBlock } from '@/shared/ui/code-block';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/shared/ui/banner';

import { goesOnWith, openProviderDialog } from '../model/dialog';
import { describeFailure, useConnection, useRemoveConnection, useToolSignIn } from '../model/connection';
import { actionsFor, docsLabel, optionOf, signInTool, type ProblemAction, type ProblemActionKind } from '../model/problems';
import { terminalTitle, waitingFor } from '../model/words';

/** The commands that fix a problem, ready to be copied into a terminal. */
export function ProblemSteps({ steps, title }: { steps: readonly string[]; title: string }) {

    return steps.length > 0 && <CodeBlock code={steps.join('\n')} language="bash" title={title} wrap size="compact" className="rounded-lg" />;
}

/** The latest run, when it failed because of the problem. */
export interface FailedRun {
    /** The words of the problem, and what the run left behind. */
    reason: string;
    /** Absent while no run can start. */
    onContinue?: () => void;
}

interface ProviderProblemProps {
    problem: AgentProblem;
    /** Where TendonAI runs, and with it the tool that the steps are for. */
    place?: ConnectionStatus['place'];
    /** Told together with the problem, so the same words do not stand in two boxes. */
    run?: FailedRun;
    /** Runs still work: a used-up limit, for example. */
    notice?: boolean;
    /** Off next to a form, whose own button comes first. */
    leading?: boolean;
    actions?: readonly ProblemAction[];
    /** The action that is running; the others wait for it. */
    pending?: ProblemActionKind;
    onAction?: (kind: ProblemActionKind) => void;
    /** What went wrong with the last action. */
    failure?: string;
}

/** One problem of the provider: what it is, how it is fixed, and the buttons that help. */
export function ProviderProblem({ problem, place = 'computer', run, notice = false, leading = !notice, actions = [], pending, onAction, failure }: ProviderProblemProps) {

    const { title, detail, hint, steps, docsUrl } = problem;

    const onContinue = run?.onContinue;

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <Banner status={run ? 'error' : notice ? 'default' : 'warning'} size="compact" role="status">
                <BannerTitle>{run ? 'This run did not finish' : title}</BannerTitle>
                <BannerDescription className="break-words">
                    {run?.reason ?? detail}
                    {hint ? ' ' + hint : ''}
                    {failure ? ' ' + failure : ''}
                </BannerDescription>
                {(actions.length > 0 || onContinue || docsUrl) && (
                    <BannerActions>
                        {actions.map(({ kind, label }, index) => (
                            <BannerAction
                                key={kind}
                                variant={index > 0 ? 'ghost' : leading ? 'primary' : 'secondary'}
                                loading={pending === kind}
                                disabled={pending !== undefined && pending !== kind}
                                onClick={() => onAction?.(kind)}
                            >
                                {label}
                            </BannerAction>
                        ))}
                        {/* Last, because it only fails again before the rest is done. */}
                        {onContinue && (
                            <BannerAction variant="ghost" trailingIcon={ArrowRight} onClick={onContinue}>
                                Continue
                            </BannerAction>
                        )}
                        {docsUrl && (
                            <BannerAction variant="ghost" href={docsUrl} external trailingIcon={ExternalLink}>
                                {docsLabel(problem.code)}
                            </BannerAction>
                        )}
                    </BannerActions>
                )}
            </Banner>
            <ProblemSteps steps={steps} title={terminalTitle(place)} />
        </div>
    );
}

/** Whether a sign-in needs more room than a notice has: one shows a code, another asks for one. */
const needsPanel = ({ code, asksForCode }: SignIn) => code !== undefined || asksForCode === true;

/** A sign-in that waits for the user in another tab. The link stays, for browsers that block the tab. */
function SignInWaiting({ name, signIn, onOpen, onCancel, cancelling }: { name: string; signIn: SignIn; onOpen: () => void; onCancel: () => void; cancelling: boolean }) {

    return (
        <Banner status="info" size="compact" role="status">
            <BannerTitle>Waiting for your sign-in to {name}</BannerTitle>
            <BannerDescription>{waitingFor(signIn)}</BannerDescription>
            <BannerActions>
                {needsPanel(signIn) ? (
                    <BannerAction variant="secondary" onClick={onOpen}>
                        {signIn.code ? 'Show the code' : 'Enter the code'}
                    </BannerAction>
                ) : (
                    <BannerAction variant="secondary" href={signIn.url} external trailingIcon={ExternalLink}>
                        Open the sign-in page
                    </BannerAction>
                )}
                <BannerAction variant="ghost" loading={cancelling} onClick={onCancel}>
                    Cancel
                </BannerAction>
            </BannerActions>
        </Banner>
    );
}

/** Asks again on request. Apart from the checks that run by themselves, which show nothing. */
export function useCheckAgain(refresh: () => Promise<void>) {

    const [checking, setChecking] = useState(false);

    return {
        checking,
        check: () => {

            setChecking(true);
            void refresh().finally(() => setChecking(false));
        },
    };
}

interface ConnectionNoticeProps {
    /** The run that failed because of what the notice tells. */
    run?: FailedRun;
    /** Opens the settings of the provider in use, unless the dialog does. */
    onEdit?: () => void;
    onChoose?: () => void;
}

/** Whatever keeps the design agent from working, or soon will, with the way out. Empty while all is well. */
export function ConnectionNotice({ run, onEdit, onChoose }: ConnectionNoticeProps) {

    const { status, offline, trouble, problem, recheck } = useConnection();

    const { checking, check } = useCheckAgain(recheck);

    const signIn = useToolSignIn(status && signInTool(status), (started) => {

        const purpose = status ? goesOnWith(started.provider, status) : {};

        // For a team it is not done with the sign-in: the window also connects it.
        if (needsPanel(started) || purpose.team) openProviderDialog(started.provider, purpose);
    });

    const remove = useRemoveConnection();

    if (offline)
        return (
            <Banner status="error" size="compact" role="status">
                <BannerTitle>{trouble ? 'The server has a problem' : 'Can’t reach the server'}</BannerTitle>
                <BannerDescription>{trouble ?? 'Check that ' + env.VITE_APP_NAME + ' is running and that you are online. This page keeps trying.'}</BannerDescription>
                <BannerActions>
                    <BannerAction variant="secondary" loading={checking} onClick={check}>
                        Try now
                    </BannerAction>
                </BannerActions>
            </Banner>
        );

    if (!status) return null;

    const waiting = status.signIn;

    if (waiting && !status.ready)
        return (
            <SignInWaiting
                name={optionOf(status.options, waiting.provider)?.name ?? 'the tool'}
                signIn={waiting}
                onOpen={() => openProviderDialog(waiting.provider, goesOnWith(waiting.provider, status))}
                cancelling={signIn.cancelling}
                onCancel={signIn.cancel}
            />
        );

    if (!problem) return null;

    return (
        <ProviderProblem
            problem={problem}
            place={status.place}
            run={run}
            notice={status.ready}
            actions={actionsFor(problem, status)}
            pending={signIn.starting ? 'sign-in' : checking ? 'check' : remove.isPending ? 'accept' : undefined}
            failure={signIn.failure ?? (remove.error ? describeFailure(remove.error) : undefined)}
            onAction={(kind) => {

                if (kind === 'sign-in') signIn.start();
                else if (kind === 'check') check();
                // Nothing of the user's own works any more, so forgetting it leaves the server's.
                else if (kind === 'accept') remove.mutate();
                else if (kind === 'edit' && onEdit) onEdit();
                else if (kind === 'choose' && onChoose) onChoose();
                else openProviderDialog(kind === 'edit' ? status.provider : undefined);
            }}
        />
    );
}
