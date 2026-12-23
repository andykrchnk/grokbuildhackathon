import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { KeyRound } from 'lucide-react';

import { DEMO_LIMITS, type SignInProvider } from '@repo/types';
import { BrandMark } from '@/shared/components/brand-mark';
import { env } from '@/shared/config/env';
import { sharePicture } from '@/shared/config/share';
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

// Stands in for the picture on narrow screens, so nobody downloads what they do not see.
const EMPTY = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

const outcomes: Record<Deleted, string> = {
    deleted: 'Your account and everything in it was deleted.',
    closed: 'Your account is closed. The server deletes the rest by itself.',
};

/** The picture that link previews show, cut to its machine: the words in it start left of what any window shape leaves visible. */
function Machine() {

    return (
        <div className="relative hidden overflow-hidden bg-[#0e0f11] [container-type:size] min-[960px]:block">
            <picture>
                <source media="(min-width: 960px)" srcSet={sharePicture.src} />
                <img
                    src={EMPTY}
                    alt={sharePicture.alt}
                    className="absolute top-1/2 left-1/2 aspect-[1200/630] w-[max(211%,190.5cqh)] max-w-none -translate-x-3/4 -translate-y-1/2"
                />
            </picture>
            {/* The picture is dark in the light theme too, so the text on it is always light. */}
            <Award className="absolute right-8 bottom-8 [--foreground:#ecedef] [--muted-foreground:#969aa3]" />
        </div>
    );
}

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
        <div className="grid min-h-dvh bg-background text-foreground min-[960px]:grid-cols-2">
            {/* From the top instead of centered, so a message or the password form does not move the title. */}
            <main className="px-6 pt-[max(3.5rem,calc(50dvh-14rem))] pb-12">
                <div className="mx-auto flex w-full max-w-80 flex-col gap-8">
                    <header className="flex flex-col gap-3">
                        <BrandMark size={24} className="text-foreground" label={env.VITE_APP_NAME} />
                        <h1 className={typeClass('display')}>Sign in to {env.VITE_APP_NAME}</h1>
                        <p className={cn('text-pretty text-muted-foreground', typeClass('subtitle'))}>
                            Give your AI agents a 3D workshop with real physics. They build, test and fix your machine until it does what you asked.
                        </p>
                    </header>
                    {(deleted || ended) && (
                        <Banner status={deleted === 'deleted' ? 'success' : 'info'} size="compact">
                            <BannerTitle>{deleted ? outcomes[deleted] : 'Your session ended. Sign in again.'}</BannerTitle>
                        </Banner>
                    )}
                    <div className="flex flex-col gap-3">
                        <div key={form ? 'form' : 'ways'} className="reveal-product-subtle flex flex-col gap-2">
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
                    <Award className="min-[960px]:hidden" />
                    <footer className={cn('flex flex-col items-start gap-2 text-muted-foreground', typeClass('caption'))}>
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
            <Machine />
        </div>
    );
}
