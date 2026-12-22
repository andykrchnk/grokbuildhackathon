import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Pencil, Trash2 } from 'lucide-react';

import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Banner, BannerAction, BannerActions, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog';
import { Field, FieldError, FieldLabel } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';
import { Skeleton } from '@/shared/ui/skeleton';

import { cancelPasskeyRequest, passkeysSupported, useAddPasskey, usePasskeys, useRemovePasskey, useRenamePasskey, type Passkey } from '../api/passkeys';
import { AuthError } from '../api/session';

const date = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' });

const NAME_MAX = 40;

// A device that has not answered by then probably shows no dialog.
const SLOW_MS = 12_000;

/** The name of a passkey as a field in its own row. */
function RenamePasskey({ passkey, onClose }: { passkey: Passkey; onClose: () => void }) {

    const [name, setName] = useState(passkey.name);

    const rename = useRenamePasskey();

    const trimmed = name.trim();

    function submit(event: FormEvent) {

        event.preventDefault();

        if (!trimmed || rename.isPending) return;

        if (trimmed === passkey.name) onClose();
        else rename.mutate({ id: passkey.id, name: trimmed }, { onSuccess: onClose });
    }

    return (
        <form onSubmit={submit} className="flex min-w-0 flex-1 flex-col gap-1" noValidate>
            <div className="flex items-center gap-1">
                <Input
                    size="compact"
                    autoFocus
                    autoComplete="off"
                    aria-label="Passkey name"
                    aria-invalid={rename.error ? true : undefined}
                    maxLength={NAME_MAX}
                    value={name}
                    onFocus={(event) => event.target.select()}
                    onChange={(event) => setName(event.target.value)}
                    onKeyDown={(event) => {

                        if (event.key !== 'Escape') return;

                        // Escape ends the renaming, not the dialog around it.
                        event.stopPropagation();
                        event.nativeEvent.stopImmediatePropagation();
                        onClose();
                    }}
                />
                <Button type="button" variant="ghost" size="compact" disabled={rename.isPending} onClick={onClose}>
                    Cancel
                </Button>
                <Button type="submit" size="compact" loading={rename.isPending} disabled={!trimmed}>
                    Save
                </Button>
            </div>
            {rename.error && <FieldError errors={[{ message: rename.error.message }]} />}
        </form>
    );
}

/** One passkey. Removing asks once more in the same row, because it cannot be undone. */
function PasskeyRow({ passkey }: { passkey: Passkey }) {

    const [asking, setAsking] = useState(false);

    const [renaming, setRenaming] = useState(false);

    const remove = useRemovePasskey();

    const used = passkey.lastUsedAt ? 'Last used ' + date.format(new Date(passkey.lastUsedAt)) : 'Not used yet';

    const askRef = useRef<HTMLButtonElement>(null);

    const renameRef = useRef<HTMLButtonElement>(null);

    // Closing a step puts the focus back on the button that opened it.
    const opener = useRef<typeof askRef | null>(null);

    // Before the paint: the dialog takes a focus that is lost for longer.
    useLayoutEffect(() => {

        if (asking) opener.current = askRef;
        else if (renaming) opener.current = renameRef;
        else {

            opener.current?.current?.focus();
            opener.current = null;
        }
    }, [asking, renaming]);

    if (renaming)
        return (
            <li className="flex min-h-14 items-center border-b py-2 last:border-b-0">
                <RenamePasskey passkey={passkey} onClose={() => setRenaming(false)} />
            </li>
        );

    return (
        <li className="flex min-h-14 items-center gap-3 border-b py-2 last:border-b-0">
            <div className="min-w-0 flex-1">
                <p className={cn('truncate', typeClass('body'))}>{passkey.name}</p>
                <p className={cn('text-muted-foreground', typeClass('caption'))}>
                    {asking ? 'Remove this passkey?' : (remove.error?.message ?? `Added ${date.format(new Date(passkey.createdAt))} · ${used}`)}
                </p>
            </div>
            {asking ? (
                <div className="flex shrink-0 gap-1">
                    <Button variant="ghost" size="compact" autoFocus disabled={remove.isPending} onClick={() => setAsking(false)}>
                        Cancel
                    </Button>
                    <Button
                        variant="destructive"
                        size="compact"
                        loading={remove.isPending}
                        aria-label={'Remove ' + passkey.name}
                        onClick={() => remove.mutate(passkey.id, { onError: () => setAsking(false) })}
                    >
                        Remove
                    </Button>
                </div>
            ) : (
                <div className="flex shrink-0 gap-1">
                    <Button ref={renameRef} variant="ghost" size="icon-compact" aria-label={`Rename ${passkey.name}…`} onClick={() => setRenaming(true)}>
                        <Pencil />
                    </Button>
                    <Button ref={askRef} variant="ghost" size="icon-compact" aria-label={`Remove ${passkey.name}…`} onClick={() => setAsking(true)}>
                        <Trash2 />
                    </Button>
                </div>
            )}
        </li>
    );
}

function PasskeyList() {

    const { data, isError, refetch } = usePasskeys({ enabled: true });

    const listRef = useRef<HTMLDivElement>(null);

    const count = data?.passkeys.length;

    // A removed row takes the focused button with it; keep the focus in the list.
    useEffect(() => {

        if (count !== undefined && document.activeElement === document.body) listRef.current?.focus();
    }, [count]);

    if (isError && !data)
        return (
            <Banner status="error" size="compact">
                <BannerTitle>Couldn’t load your passkeys</BannerTitle>
                <BannerActions>
                    <BannerAction onClick={() => void refetch()}>Try again</BannerAction>
                </BannerActions>
            </Banner>
        );

    if (!data)
        return (
            <div aria-busy className="flex min-h-14 flex-col justify-center gap-2">
                <span role="status" className="sr-only">
                    Loading passkeys
                </span>
                <Skeleton className="h-3 w-32 rounded-sm" />
                <Skeleton className="h-2.5 w-48 rounded-sm" />
            </div>
        );

    return (
        <div ref={listRef} tabIndex={-1} role="group" aria-label="Your passkeys" className="outline-none">
            {data.passkeys.length ? (
                <ul className="-mr-2 max-h-[40dvh] overflow-y-auto pr-2">
                    {data.passkeys.map((passkey) => (
                        <PasskeyRow key={passkey.id} passkey={passkey} />
                    ))}
                </ul>
            ) : (
                <p className={cn('flex min-h-14 items-center text-muted-foreground', typeClass('body'))}>No passkeys yet.</p>
            )}
        </div>
    );
}

/** Adds a passkey. The password is asked for only when the server wants it. */
function AddPasskey({ username, onClose }: { username: string; onClose: () => void }) {

    const [password, setPassword] = useState('');

    const [confirming, setConfirming] = useState(false);

    const add = useAddPasskey();

    const { data } = usePasskeys({ enabled: true });

    const full = data !== undefined && data.passkeys.length >= data.limit;

    const supported = passkeysSupported();

    const [slow, setSlow] = useState(false);

    // Some browsers neither show their dialog nor say that they cannot.
    useEffect(() => {

        if (!add.isPending) return;

        const timer = window.setTimeout(() => setSlow(true), SLOW_MS);

        return () => {

            window.clearTimeout(timer);
            setSlow(false);
        };
    }, [add.isPending]);

    // Closing the dialog ends a request the device has not answered.
    useEffect(() => cancelPasskeyRequest, []);

    function submit(event: FormEvent) {

        event.preventDefault();

        if (add.isPending || full || !supported || (confirming && !password)) return;

        add.mutate(password || undefined, {
            onSuccess: () => setConfirming(false),
            onError: (error) => {

                if (error instanceof AuthError && error.code === 'password_required') setConfirming(true);
            },
            onSettled: () => setPassword(''),
        });
    }

    // Asking for the password is the next step, not a failure.
    const error = add.error instanceof AuthError && add.error.code === 'password_required' ? undefined : add.error?.message;

    return (
        <form onSubmit={submit} noValidate>
            {confirming && (
                <Field className="mt-4" data-invalid={error ? true : undefined}>
                    {/* Tells password managers whose password this is. */}
                    <input type="text" autoComplete="username" value={username} readOnly hidden />
                    <FieldLabel htmlFor="passkey-password">Confirm your password</FieldLabel>
                    <Input
                        id="passkey-password"
                        type="password"
                        autoComplete="current-password"
                        autoFocus
                        aria-invalid={error ? true : undefined}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                    />
                    {error && <FieldError errors={[{ message: error }]} />}
                </Field>
            )}
            {!confirming && error && <FieldError className="mt-4" errors={[{ message: error }]} />}
            {slow && (
                <p role="status" className={cn('mt-4 text-muted-foreground', typeClass('caption'))}>
                    Waiting for your device. If no dialog opened, reload the page and add the passkey first thing, or use another browser.
                </p>
            )}
            {!supported && <p className={cn('mt-4 text-muted-foreground', typeClass('caption'))}>This browser cannot create passkeys on this address.</p>}
            {supported && full && <p className={cn('mt-4 text-muted-foreground', typeClass('caption'))}>You have {data.limit} passkeys, the most an account can hold.</p>}
            <DialogFooter>
                <Button type="button" variant="secondary" onClick={onClose}>
                    Close
                </Button>
                {supported && (
                    <Button type="submit" loading={add.isPending} disabled={full || (confirming && !password)}>
                        Add passkey
                    </Button>
                )}
            </DialogFooter>
        </form>
    );
}

export function PasskeysDialog({ username, open, onOpenChange }: { username: string; open: boolean; onOpenChange: (open: boolean) => void }) {

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent size="sm">
                <DialogHeader>
                    <DialogTitle>Passkeys</DialogTitle>
                    <DialogDescription>Sign in with your fingerprint, face or device PIN instead of your password.</DialogDescription>
                </DialogHeader>
                <PasskeyList />
                <AddPasskey username={username} onClose={() => onOpenChange(false)} />
            </DialogContent>
        </Dialog>
    );
}
