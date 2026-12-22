import { useEffect, useRef } from 'react';
import {
    browserSupportsWebAuthn,
    browserSupportsWebAuthnAutofill,
    startAuthentication,
    startRegistration,
    WebAuthnAbortService,
    type PublicKeyCredentialCreationOptionsJSON,
    type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiFetch } from '@/shared/api/http';

import { AuthError, postAuth, SESSION_KEY, type Session } from './session';

export interface Passkey {
    id: string;
    name: string;
    createdAt: string;
    lastUsedAt?: string;
}

const PASSKEYS_KEY = ['passkeys'] as const;

// The server's challenge lasts five minutes, so an offer that waits longer gets a new one.
const RENEW_OFFER_MS = 4 * 60 * 1000;

/** False without WebAuthn, and on plain IP addresses, where browsers refuse passkeys. */
export function passkeysSupported() {

    return browserSupportsWebAuthn() && !/^[\d.]+$|^\[/.test(window.location.hostname);
}

/**
 * True in Safari and in every browser on an iPhone or iPad. An autofill offer there can stay open
 * after it is cancelled, and the next request for a passkey then waits for ever. The button
 * needs no offer.
 */
function keepsOffersOpen() {

    return window.navigator.vendor === 'Apple Computer, Inc.';
}

/** Says what happened on the device in plain words. Browsers report "cancelled", "timed out" and "nothing found" alike. */
function describe(error: unknown, cancelled: string) {

    if (error instanceof AuthError) return error;

    switch (error instanceof Error ? error.name : '') {
        case 'AbortError':
        case 'NotAllowedError':
            return new AuthError(cancelled);
        case 'InvalidStateError':
            return new AuthError('This device already has a passkey for your account.');
        case 'ConstraintError':
        case 'NotSupportedError':
            return new AuthError('This device cannot create a passkey. Try another device or a password manager.');
        case 'SecurityError':
            return new AuthError('Passkeys do not work on this address.');
        default:
            return new AuthError('The passkey did not work. Try again.');
    }
}

/** Asks for any passkey of this site and signs in with it. */
export function usePasskeySignIn() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: async () => {

            const optionsJSON = await postAuth<PublicKeyCredentialRequestOptionsJSON>('/auth/passkey/options');

            const answer = await startAuthentication({ optionsJSON }).catch((error: unknown) => {

                throw describe(error, 'No passkey was used. Try again or enter your password.');
            });

            return postAuth<Session>('/auth/passkey/login', answer);
        },
        onSuccess: (session) => client.setQueryData(SESSION_KEY, session),
    });
}

/**
 * Lists passkeys in the browser's autofill for the field marked `webauthn`. Quiet until
 * someone picks one: then `onError` gets a refusal, and success signs in. Pass `paused`
 * while another request is open, because a browser runs only one at a time.
 */
export function usePasskeyAutofill({ paused, onError }: { paused: boolean; onError: (message: string) => void }) {

    const client = useQueryClient();

    const report = useRef(onError);

    useEffect(() => {

        report.current = onError;
    });

    useEffect(() => {

        if (paused || !passkeysSupported() || keepsOffersOpen()) return;

        let active = true;

        async function ask() {

            if (!(await browserSupportsWebAuthnAutofill())) return undefined;

            const optionsJSON = await postAuth<PublicKeyCredentialRequestOptionsJSON>('/auth/passkey/options');

            // Starting now would cancel a request the user opened meanwhile.
            return active ? startAuthentication({ optionsJSON, useBrowserAutofill: true }) : undefined;
        }

        async function offer() {

            // An offer that fails or is cancelled leaves the password form as it is.
            const answer = await ask().catch(() => undefined);

            if (!answer) return;

            try {

                client.setQueryData(SESSION_KEY, await postAuth<Session>('/auth/passkey/login', answer));
            } catch (error) {

                if (active && error instanceof AuthError) report.current(error.message);
            }
        }

        void offer();

        const timer = window.setInterval(() => void offer(), RENEW_OFFER_MS);

        return () => {

            active = false;
            window.clearInterval(timer);
        };
    }, [client, paused]);

    // Leaving the screen ends the open offer.
    useEffect(() => () => WebAuthnAbortService.cancelCeremony(), []);
}

export function usePasskeys({ enabled }: { enabled: boolean }) {

    return useQuery({
        queryKey: PASSKEYS_KEY,
        enabled,
        queryFn: async () => {

            const response = await apiFetch('/auth/passkeys');

            if (!response.ok) throw new Error('Could not load passkeys.');

            return (await response.json()) as { passkeys: Passkey[]; limit: number };
        },
    });
}

/** Creates a passkey on this device. Fails with the code `password_required` when the sign-in is not recent. */
export function useAddPasskey() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: async (password?: string) => {

            const optionsJSON = await postAuth<PublicKeyCredentialCreationOptionsJSON>('/auth/passkeys/options', password ? { password } : {});

            const answer = await startRegistration({ optionsJSON }).catch((error: unknown) => {

                throw describe(error, 'No passkey was added.');
            });

            return (await postAuth<{ passkey: Passkey }>('/auth/passkeys', answer)).passkey;
        },
        onSettled: () => client.invalidateQueries({ queryKey: PASSKEYS_KEY }),
    });
}

/** Ends a request the device never answered, so the next one can start. */
export const cancelPasskeyRequest = () => WebAuthnAbortService.cancelCeremony();

export function useRenamePasskey() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: (passkey: Pick<Passkey, 'id' | 'name'>) => postAuth('/auth/passkeys/rename', passkey),
        onSettled: () => client.invalidateQueries({ queryKey: PASSKEYS_KEY }),
    });
}

export function useRemovePasskey() {

    const client = useQueryClient();

    return useMutation({
        mutationFn: (id: string) => postAuth('/auth/passkeys/remove', { id }),
        onSettled: () => client.invalidateQueries({ queryKey: PASSKEYS_KEY }),
    });
}
