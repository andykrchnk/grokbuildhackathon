import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { ChatError } from '../api/agent.ts';
import { fetchAuthStatus, startGrokLogin, type AuthBlocker, type AuthStatus } from '../api/auth.ts';

const AUTH_KEY = ['agent', 'authStatus'] as const;

export function useAgentAuth() {

    const client = useQueryClient();

    const [waiting, setWaiting] = useState(false);

    const [error, setError] = useState('');

    const status = useQuery({
        queryKey: AUTH_KEY,
        queryFn: fetchAuthStatus,
        refetchInterval: waiting ? 1500 : 8000,
        retry: 1,
    });

    useEffect(() => {

        if (waiting && status.data?.signedIn) {

            setWaiting(false);
            setError('');
        }
    }, [waiting, status.data?.signedIn]);

    const login = useMutation({
        mutationFn: async () => {

            setError('');

            const { url } = await startGrokLogin();

            window.open(url, '_blank', 'noopener,noreferrer');
            setWaiting(true);

            return url;
        },
        onError: (cause) => {

            setWaiting(false);
            setError(cause instanceof ChatError ? cause.message : 'Could not start Grok sign-in.');
            void client.invalidateQueries({ queryKey: AUTH_KEY });
        },
        onSuccess: async () => {

            await client.invalidateQueries({ queryKey: AUTH_KEY });
        },
    });

    const auth: AuthStatus | undefined = status.data;

    const blocker: AuthBlocker | undefined = auth?.blocker;

    const needsLogin = blocker?.code === 'not_signed_in';

    const blocked = Boolean(blocker) || status.isError;

    return {
        auth,
        blocker,
        needsLogin,
        blocked,
        waiting,
        error: error || (status.isError ? 'Could not check Grok sign-in status. Is the API running on port 3001?' : ''),
        connecting: login.isPending || waiting,
        connect: () => login.mutate(),
        refresh: () => client.invalidateQueries({ queryKey: AUTH_KEY }),
    };
}
