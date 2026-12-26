import { useState, type FormEvent } from 'react';

import { DELETE_WORD, DeleteAccountInputZod, type Account, type SignInProvider } from '@repo/types';
import { env } from '@/shared/config/env';
import { Banner, BannerDescription, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';

import { AuthError, useDeleteAccount, useServiceSignIn } from '../api/session';
import { useArrival } from '../model/arrival';
import { DELETING, describeFailure, serviceNames } from '../model/callback';

import { ServiceButton } from './ServiceButton';

interface StepProps {
    provider: SignInProvider;
    onClose: () => void;
}

interface FormProps extends Pick<Account, 'username'> {
    remove: ReturnType<typeof useDeleteAccount>;
    onClose: () => void;
}

/** The way through the service, which shows that the person at the keyboard owns the account. */
function SignInAgain({ provider, onClose }: StepProps) {

    const service = useServiceSignIn();

    const { failure } = useArrival();

    const error = service.failure ?? (failure && describeFailure(failure, env.VITE_APP_NAME));

    return (
        <>
            <p>For your safety, sign in again before you delete the account.</p>
            {error && <FieldError className="mt-4" errors={[{ message: error }]} />}
            <DialogFooter>
                <Button variant="secondary" className="h-10" disabled={service.leaving !== undefined} onClick={onClose}>
                    Cancel
                </Button>
                <ServiceButton provider={provider} autoFocus loading={service.leaving !== undefined} onClick={() => service.start({ provider, back: DELETING, confirm: true })} />
            </DialogFooter>
        </>
    );
}

function DeleteForm({ remove, username, onClose }: FormProps) {

    const [word, setWord] = useState('');

    const { confirmed } = useArrival();

    const input = { username, word };

    const ready = DeleteAccountInputZod.safeParse(input).success && !remove.isUnsure;

    // The page leaves right after, and nothing may be pressed until then.
    const working = remove.isPending || remove.isSuccess;

    function submit(event: FormEvent) {

        event.preventDefault();

        if (ready && !working) remove.mutate(input);
    }

    return (
        <form onSubmit={submit} noValidate>
            {remove.isError && (
                <Banner status={remove.isUnsure ? 'warning' : 'error'} size="compact" role="alert" className="mb-4">
                    <BannerTitle>{remove.isUnsure ? 'No answer from the server' : 'Account not deleted'}</BannerTitle>
                    <BannerDescription>
                        {remove.isUnsure ? 'Your account may be deleted already. This page tells you as soon as the server answers.' : remove.error.message}
                    </BannerDescription>
                </Banner>
            )}
            <Field>
                <FieldLabel htmlFor="delete-word">Type “{DELETE_WORD}” to confirm</FieldLabel>
                <Input
                    id="delete-word"
                    autoFocus
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    disabled={working}
                    value={word}
                    onChange={(event) => setWord(event.target.value)}
                />
                {confirmed && <FieldDescription>You signed in again. This is the last step.</FieldDescription>}
            </Field>
            <DialogFooter>
                <Button type="button" variant="secondary" disabled={working} onClick={onClose}>
                    Cancel
                </Button>
                <Button type="submit" variant="destructive" loading={working} disabled={!ready}>
                    Delete account
                </Button>
            </DialogFooter>
        </form>
    );
}

/** Deletes the account of a member after they typed a word, and after a fresh sign-in when the last one is some time ago. */
export function DeleteAccountDialog({ username, name, provider, open, onClose }: StepProps & Pick<Account, 'username' | 'name'> & { open: boolean }) {

    const remove = useDeleteAccount();

    const failed = useArrival((state) => state.failure !== undefined);

    const again = failed || (remove.error instanceof AuthError && remove.error.code === 'sign_in_again');

    const close = () => {

        remove.reset();
        onClose();
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !remove.isPending && !remove.isSuccess && close()}>
            <DialogContent size="sm">
                <DialogHeader>
                    {/* Somebody can have one account with Google and another one with GitHub. */}
                    <DialogTitle className="pr-8 wrap-anywhere">Delete the account “{name}”?</DialogTitle>
                    <DialogDescription>
                        You sign in to it with {serviceNames[provider]}. This deletes its projects, conversations, models, team of agents and AI connection for good. Nobody can
                        bring them back. Your {serviceNames[provider]} account itself does not change.
                    </DialogDescription>
                </DialogHeader>
                {again ? <SignInAgain provider={provider} onClose={close} /> : <DeleteForm remove={remove} username={username} onClose={close} />}
            </DialogContent>
        </Dialog>
    );
}
