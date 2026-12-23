import { z } from 'zod';

/** The services people can sign in with; each works only where the operator registered TendonAI with it. */
export const SignInProviderZod = z.enum(['google', 'github']);
export type SignInProvider = z.infer<typeof SignInProviderZod>;

/** An admin shares the projects of the team and has no limits; everybody else has a private workspace. */
export const RoleZod = z.enum(['admin', 'member']);
export type Role = z.infer<typeof RoleZod>;

/** What a member gets, removed projects included. The sentences that people read say "one project" in words. */
export const DEMO_LIMITS = { projects: 1, megabytes: 25 } as const;

/** Who is signed in, as `/auth/me` tells it. `username` is the stable ID and may be unreadable, so pages show `name`. */
export const AccountZod = z.object({
    username: z.string(),
    name: z.string(),
    role: RoleZod,
    /** Absent for an account with a password. */
    provider: SignInProviderZod.optional(),
});
export type Account = z.infer<typeof AccountZod>;

/** Why a sign-in with a service did not work. The callback puts only one of these words into the address of the page. */
export const SignInErrorZod = z.enum([
    /** The person refused, or went back. */
    'canceled',
    /** The sign-in took too long, or was used before. */
    'expired',
    /** The service did not confirm who it is. */
    'refused',
    'unreachable',
    /** The browser kept no cookie. */
    'cookie',
    /** This service is not set up here. */
    'off',
    /** No new accounts right now. */
    'full',
    /** Too many attempts. */
    'busy',
    /** A check of who is there ended in another account. */
    'other',
    /** The last account of this person is not completely deleted yet. */
    'deleting',
]);
export type SignInError = z.infer<typeof SignInErrorZod>;

export const OAuthStartInputZod = z.object({
    provider: SignInProviderZod,
    /** The page to come back to: a path of this app with its query. */
    back: z.string().max(300).optional(),
    /** Only proves again who is signed in, which deleting an account asks for. */
    confirm: z.literal(true).optional(),
});
export type OAuthStartInput = z.infer<typeof OAuthStartInputZod>;

/** The word a person types before their account is deleted. */
export const DELETE_WORD = 'delete';

export const DeleteAccountInputZod = z.object({
    /** The account the page shows. Somebody else may have signed in in the same browser since. */
    username: z.string(),
    word: z.string().trim().toLowerCase().pipe(z.literal(DELETE_WORD)),
});
export type DeleteAccountInput = z.input<typeof DeleteAccountInputZod>;
