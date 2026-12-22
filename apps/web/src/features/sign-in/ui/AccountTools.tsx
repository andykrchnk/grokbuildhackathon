import { useState } from 'react';
import { KeyRound, LogOut } from 'lucide-react';

import { Tool } from '@/shared/components/tool';

import { useSession, useSignOut } from '../api/session';

import { PasskeysDialog } from './PasskeysDialog';

/** Passkeys and Sign out, for a toolbar. Empty when the server runs without sign-in. */
export function AccountTools() {

    const username = useSession().data?.username;

    const signOut = useSignOut();

    const [open, setOpen] = useState(false);

    if (!username) return null;

    return (
        <>
            <Tool label="Passkeys" className="h-8 w-8 rounded-lg" aria-haspopup="dialog" onClick={() => setOpen(true)}>
                <KeyRound className="size-4" />
            </Tool>
            <Tool label={signOut.isError ? 'Could not sign out. Try again' : 'Sign out ' + username} className="h-8 w-8 rounded-lg" onClick={() => signOut.mutate()}>
                <LogOut className="size-4" />
            </Tool>
            <PasskeysDialog username={username} open={open} onOpenChange={setOpen} />
        </>
    );
}
