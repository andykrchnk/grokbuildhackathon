import { useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';

import { BrandMark } from '@/shared/components/brand-mark';
import { env } from '@/shared/config/env';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';

import { passkeysSupported, usePasskeyAutofill, usePasskeySignIn } from '../api/passkeys';
import { useLocalSignIn, useLocalSignInOffer, useSignIn } from '../api/session';

export function SignInScreen({ unreachable }: { unreachable?: boolean }) {

    const [username, setUsername] = useState('');

    const [password, setPassword] = useState('');

    const [autofillError, setAutofillError] = useState('');

    const signIn = useSignIn();

    const passkey = usePasskeySignIn();

    const local = useLocalSignIn();

    const localOffer = useLocalSignInOffer();

    const busy = signIn.isPending || passkey.isPending || local.isPending;

    usePasskeyAutofill({ paused: busy, onError: setAutofillError });

    /** Clears what the last attempt said, so only one message shows at a time. */
    function start(attempt: () => void) {

        if (busy) return;

        setAutofillError('');
        signIn.reset();
        passkey.reset();
        local.reset();
        attempt();
    }

    function submit(event: FormEvent) {

        event.preventDefault();

        // Enter submits even while the button is disabled.
        if (username.trim() && password) start(() => signIn.mutate({ username, password }));
    }

    const passwordError = signIn.error?.message ?? (unreachable ? 'Could not reach the server. Try again in a moment.' : undefined);

    const otherError = passkey.error?.message ?? local.error?.message ?? autofillError;

    return (
        <main className="grid min-h-dvh place-items-center bg-background px-6 text-foreground">
            <form onSubmit={submit} className="flex w-full max-w-80 flex-col gap-8" noValidate>
                <div className="flex flex-col gap-3">
                    <BrandMark size={24} className="text-foreground" label={env.VITE_APP_NAME} />
                    <h1 className={typeClass('title')} style={{ fontVariationSettings: `'wght' ${fontWeights.semibold}` }}>
                        Sign in to {env.VITE_APP_NAME}
                    </h1>
                    <p className={cn(typeClass('body'), 'text-muted-foreground')}>Access is limited to invited accounts.</p>
                </div>
                <FieldGroup>
                    <Field>
                        <FieldLabel htmlFor="sign-in-username">Username</FieldLabel>
                        <Input
                            id="sign-in-username"
                            // `webauthn` last lets the browser list passkeys next to saved passwords.
                            autoComplete="username webauthn"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            autoFocus
                            required
                            value={username}
                            onChange={(event) => setUsername(event.target.value)}
                        />
                    </Field>
                    <Field data-invalid={passwordError ? true : undefined}>
                        <FieldLabel htmlFor="sign-in-password">Password</FieldLabel>
                        <Input
                            id="sign-in-password"
                            type="password"
                            autoComplete="current-password"
                            required
                            aria-invalid={passwordError ? true : undefined}
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                        />
                        {passwordError && <FieldError errors={[{ message: passwordError }]} />}
                    </Field>
                </FieldGroup>
                <div className="flex flex-col gap-2">
                    <Button type="submit" loading={signIn.isPending} disabled={!username.trim() || !password || (busy && !signIn.isPending)}>
                        Sign in
                    </Button>
                    {passkeysSupported() && (
                        <Button
                            type="button"
                            variant="secondary"
                            leadingIcon={KeyRound}
                            loading={passkey.isPending}
                            disabled={busy && !passkey.isPending}
                            onClick={() => start(() => passkey.mutate())}
                        >
                            Sign in with a passkey
                        </Button>
                    )}
                    {localOffer && (
                        <Button type="button" variant="ghost" loading={local.isPending} disabled={busy && !local.isPending} onClick={() => start(() => local.mutate())}>
                            Continue as local developer
                        </Button>
                    )}
                    {otherError && <FieldError errors={[{ message: otherError }]} className="mt-1" />}
                </div>
            </form>
        </main>
    );
}
