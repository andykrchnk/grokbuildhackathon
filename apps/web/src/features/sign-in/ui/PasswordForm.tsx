import { useState, type FormEvent } from 'react';

import { Button } from '@/shared/ui/button';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';

import { usePasskeyAutofill } from '../api/passkeys';

import type { useSignIn } from '../api/session';

interface PasswordFormProps {
    signIn: ReturnType<typeof useSignIn>;
    /** Some way to sign in is at work, this one or another. */
    busy: boolean;
    onSubmit: (input: { username: string; password: string }) => void;
    /** A passkey that was picked in the browser's list did not work. */
    onPasskeyError: (message: string) => void;
}

/** For accounts with a password. The browser lists passkeys in the first field, so they are offered only while it is there. */
export function PasswordForm({ signIn, busy, onSubmit, onPasskeyError }: PasswordFormProps) {

    const [username, setUsername] = useState('');

    const [password, setPassword] = useState('');

    usePasskeyAutofill({ paused: busy, onError: onPasskeyError });

    const filled = Boolean(username.trim() && password);

    const error = signIn.error?.message;

    function submit(event: FormEvent) {

        event.preventDefault();

        // Enter submits even while the button is disabled.
        if (filled) onSubmit({ username, password });
    }

    return (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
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
                <Field data-invalid={error ? true : undefined}>
                    <FieldLabel htmlFor="sign-in-password">Password</FieldLabel>
                    <Input
                        id="sign-in-password"
                        type="password"
                        autoComplete="current-password"
                        required
                        aria-invalid={error ? true : undefined}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                    />
                    {error && <FieldError errors={[{ message: error }]} />}
                </Field>
            </FieldGroup>
            <Button type="submit" loading={signIn.isPending} disabled={!filled || (busy && !signIn.isPending)}>
                Sign in
            </Button>
        </form>
    );
}
