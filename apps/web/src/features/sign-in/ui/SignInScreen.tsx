import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { KeyRound } from 'lucide-react';

import { DEMO_LIMITS, type SignInProvider } from '@repo/types';
import symbol from '@/shared/assets/symbol.svg';
import { BrandLogo } from '@/shared/components/brand-logo';
import { env } from '@/shared/config/env';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Banner, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
import { FieldError } from '@/shared/ui/field';

import { passkeysSupported, usePasskeySignIn } from '../api/passkeys';
import { useLocalSignIn, useLocalSignInOffer, useServiceSignIn, useSignIn, type SignInWays } from '../api/session';
import { endArrival, useArrival, type Deleted } from '../model/arrival';
import { backTo, describeFailure } from '../model/callback';

import { Award } from './Award';
import { PasswordForm } from './PasswordForm';
import { ServiceButton, tall } from './ServiceButton';

const outcomes: Record<Deleted, string> = {
    deleted: 'Your account and everything in it was deleted.',
    closed: 'Your account is closed. The server deletes the rest by itself.',
};

interface SignInScreenProps extends SignInWays {
    /** Somebody was signed in here and did not sign out. */
    ended: boolean;
}

export function SignInScreen({ providers, passwords, ended }: SignInScreenProps) {

    const service = useServiceSignIn();

    const signIn = useSignIn();

    const passkey = usePasskeySignIn();

    const local = useLocalSignIn();

    const localOffer = useLocalSignInOffer();

    // As it was when the screen opened, so the line above the buttons stays while somebody signs in.
    const [{ failure, deleted }] = useState(useArrival.getState);

    const [message, setMessage] = useState(failure ? describeFailure(failure, env.VITE_APP_NAME) : '');

    const [typing, setTyping] = useState(false);

    // Without a service the form is the way in, so nobody has to look for it.
    const form = typing || !providers.length;

    const busy = service.leaving !== undefined || signIn.isPending || passkey.isPending || local.isPending;

    const opener = useRef<HTMLButtonElement>(null);

    const typed = useRef(false);

    // Going back to the other ways puts the focus on the button that led away from them.
    useEffect(() => {

        if (!typing && typed.current) opener.current?.focus();
        typed.current = typing;
    }, [typing]);

    /** Forgets what the last attempt said, so only one message shows at a time. */
    function clear() {

        setMessage('');
        service.reset();
        signIn.reset();
        passkey.reset();
        local.reset();
    }

    function start(attempt: () => void) {

        if (busy) return;

        clear();
        endArrival();
        attempt();
    }

    function turn(toForm: boolean) {

        clear();
        setTyping(toForm);
    }

    const go = (provider: SignInProvider) => start(() => service.start({ provider, back: backTo(window.location) }));

    const error = service.failure ?? passkey.error?.message ?? local.error?.message ?? message;

    const passkeyButton = passwords && passkeysSupported() && (
        <Button
            type="button"
            variant={form ? 'secondary' : 'tertiary'}
            leadingIcon={KeyRound}
            className={form ? undefined : tall}
            loading={passkey.isPending}
            disabled={busy && !passkey.isPending}
            onClick={() => start(() => passkey.mutate())}
        >
            Sign in with a passkey
        </Button>
    );

    return (
        <div className="min-h-dvh bg-(--stage) font-brand text-foreground">
            {/* The symbol of the logo stands still next to the words. A narrow screen has no room for it. */}
            <div aria-hidden className="pointer-events-none fixed inset-0 mx-auto hidden max-w-[100rem] beside:block">
                <img src={symbol} alt="" className="absolute top-[calc(50%+1.5rem)] left-[76%] h-[min(100dvh-10rem,44vw)] max-w-none -translate-1/2" />
            </div>
            <div className="relative mx-auto flex min-h-dvh max-w-[100rem] flex-col px-6 pb-10 beside:px-[max(3rem,5vw)]">
                {/* From the top instead of centered, so a message or the password form does not move the title. */}
                <main className="mx-auto flex w-full max-w-100 flex-col pt-[max(6.5rem,15svh)] beside:mx-0 beside:max-w-[40rem] pb-10 beside:pt-[max(clamp(5.5rem,16dvh,7.5rem),calc(50dvh-17rem))] beside:pb-0">
                    <BrandLogo className="absolute top-5 left-6 h-8 beside:top-8 beside:left-[max(3rem,5vw)] beside:h-10" label={env.VITE_APP_NAME} />
                    <header className="flex flex-col gap-3 beside:gap-4">
                        <h1 className="text-[clamp(1.75rem,min(3.7vw,6.6dvh),4rem)] leading-[1.06] tracking-[-0.038em] text-balance">
                            Describe a machine. <span className="beside:block">Watch it get built.</span>
                        </h1>
                        <p className="beside:max-w-[min(30rem,46vw)] text-pretty text-muted-foreground text-[14px] leading-5 min-[960px]:text-[16px] min-[960px]:leading-6">
                            Give your AI agents a 3D workshop with real physics. They build, test and fix your machine until it does what you asked.
                        </p>
                    </header>
                    <div className="mt-7 flex w-full flex-col gap-4 beside:mt-9 beside:max-w-[min(30rem,46vw)]">
                        <h2 className={typeClass('title')}>Sign in to {env.VITE_APP_NAME}</h2>
                        {(deleted || ended) && (
                            <Banner status={deleted === 'deleted' ? 'success' : 'info'} size="compact">
                                <BannerTitle>{deleted ? outcomes[deleted] : 'Your session ended. Sign in again.'}</BannerTitle>
                            </Banner>
                        )}
                        <div className="flex flex-col gap-3">
                            <div key={form ? 'form' : 'ways'} className="flex flex-col gap-2">
                                {form ? (
                                    <>
                                        <PasswordForm
                                            signIn={signIn}
                                            busy={busy}
                                            onSubmit={(input) => start(() => signIn.mutate(input))}
                                            onPasskeyError={(text) => {

                                                clear();
                                                setMessage(text);
                                            }}
                                        />
                                        {providers.length ? (
                                            <Button type="button" variant="ghost" disabled={busy} onClick={() => turn(false)}>
                                                Other ways to sign in
                                            </Button>
                                        ) : (
                                            passkeyButton
                                        )}
                                    </>
                                ) : (
                                    <>
                                        {providers.map((provider) => (
                                            <ServiceButton
                                                key={provider}
                                                provider={provider}
                                                // On the open stage the fill is enough. A dialog, white on white, needs the border.
                                                className="[--border:transparent] dark:bg-(--surface-4) dark:[--border:transparent]"
                                                loading={service.leaving === provider}
                                                disabled={busy && service.leaving !== provider}
                                                onClick={() => go(provider)}
                                            />
                                        ))}
                                        {passkeyButton}
                                        {passwords && (
                                            <Button ref={opener} type="button" variant="ghost" disabled={busy} onClick={() => turn(true)}>
                                                Use a username and password
                                            </Button>
                                        )}
                                    </>
                                )}
                                {localOffer && (
                                    <Button type="button" variant="ghost" loading={local.isPending} disabled={busy && !local.isPending} onClick={() => start(() => local.mutate())}>
                                        Continue as local developer
                                    </Button>
                                )}
                            </div>
                            {error && <FieldError errors={[{ message: error }]} />}
                        </div>
                        <footer className={cn('mt-4 flex flex-col items-start gap-1 text-muted-foreground', typeClass('caption'))}>
                            {providers.length ? (
                                <p className="text-pretty">
                                    {env.VITE_APP_NAME} is a demo, not a finished product. You get one project of up to {DEMO_LIMITS.megabytes}&nbsp;MB.
                                </p>
                            ) : (
                                <p>Access is limited to invited accounts.</p>
                            )}
                            <Link to="/privacy" className="py-1 underline underline-offset-4 transition-colors duration-80 hover:text-foreground">
                                Privacy
                            </Link>
                        </footer>
                    </div>
                </main>
                {/* At the end of a narrow screen, where it leaves the logo alone. */}
                <Award className="mt-auto self-center beside:absolute beside:top-8 beside:right-[max(3rem,5vw)]" />
            </div>
        </div>
    );
}
