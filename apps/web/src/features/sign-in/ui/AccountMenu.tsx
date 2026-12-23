import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { CircleUser, KeyRound, LogOut, ShieldCheck, Trash2 } from 'lucide-react';

import { DEMO_LIMITS, type Account } from '@repo/types';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { DropdownContent, DropdownLabel, DropdownMenu, DropdownSeparator, DropdownTrigger } from '@/shared/ui/dropdown';
import { MenuItem } from '@/shared/ui/menu-item';
import { Tooltip } from '@/shared/ui/tooltip';

import { useAccount, useSignOut } from '../api/session';
import { endArrival, useArrival } from '../model/arrival';
import { serviceNames } from '../model/callback';

import { DeleteAccountDialog } from './DeleteAccountDialog';
import { PasskeysDialog } from './PasskeysDialog';

function Menu({ account }: { account: Account }) {

    const { name, provider, role } = account;

    const navigate = useNavigate();

    const signOut = useSignOut();

    const [open, setOpen] = useState(false);

    // Somebody who just proved who they are goes on where they left.
    const returned = useArrival((state) => state.deleting);

    const [dialog, setDialog] = useState<'passkeys' | 'delete' | undefined>(returned ? 'delete' : undefined);

    const show = (next?: typeof dialog) => {

        // What was told on arrival is over.
        endArrival();
        setDialog(next);
    };

    const label = 'Account: ' + name;

    // Passkeys belong to accounts with a password. The work of an admin belongs to the team, so only a member can delete it.
    const passkeys = !provider;

    const removable = role === 'member';

    // Rows are numbered in the order they show.
    const privacy = passkeys ? 1 : 0;

    const last = privacy + (removable ? 2 : 1);

    return (
        <>
            {/* The tooltip's trigger is a wrapper, so the button stays the menu's. */}
            <Tooltip content={label} forceOpen={open ? false : undefined}>
                <span className="inline-flex">
                    <DropdownMenu open={open} onOpenChange={setOpen}>
                        <DropdownTrigger
                            render={
                                <Button variant="ghost" size="icon" aria-label={label} className="h-8 w-8 rounded-lg">
                                    <CircleUser className="size-4" />
                                </Button>
                            }
                        />
                        <DropdownContent align="end" sideOffset={8} className="w-60">
                            <DropdownLabel className="flex flex-col">
                                <span className={cn('truncate text-foreground', typeClass('body'))}>{name}</span>
                                <span>{provider ? 'Signed in with ' + serviceNames[provider] : 'Team account'}</span>
                                {role === 'member' && <span>Demo account: one project, up&nbsp;to&nbsp;{DEMO_LIMITS.megabytes}&nbsp;MB</span>}
                            </DropdownLabel>
                            <DropdownSeparator />
                            {passkeys && <MenuItem index={0} icon={KeyRound} label="Passkeys…" onSelect={() => show('passkeys')} />}
                            <MenuItem index={privacy} icon={ShieldCheck} label="Privacy" onSelect={() => void navigate({ to: '/privacy' })} />
                            {removable && <MenuItem index={privacy + 1} icon={Trash2} label="Delete account…" destructive onSelect={() => show('delete')} />}
                            <DropdownSeparator />
                            {/* The menu stays open until the page changes, so a failure is seen where it happened. */}
                            <MenuItem
                                index={last}
                                icon={LogOut}
                                label={signOut.isPending ? 'Signing out…' : signOut.isError ? 'Could not sign out. Try again' : 'Sign out'}
                                closeOnClick={false}
                                disabled={signOut.isPending}
                                onSelect={() => signOut.mutate()}
                            />
                        </DropdownContent>
                    </DropdownMenu>
                </span>
            </Tooltip>
            {passkeys && <PasskeysDialog username={account.username} open={dialog === 'passkeys'} onOpenChange={(next) => !next && show()} />}
            {removable && provider && <DeleteAccountDialog username={account.username} name={name} provider={provider} open={dialog === 'delete'} onClose={() => show()} />}
        </>
    );
}

/** Who is signed in and what they can do about it, for a toolbar. Empty when the server runs without sign-in. */
export function AccountMenu() {

    const account = useAccount();

    return account ? <Menu account={account} /> : null;
}
