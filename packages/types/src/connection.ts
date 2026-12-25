import { z } from 'zod';

import { AgentModelZod, ModelIdZod } from './common.ts';

/** AI command line tools that are installed and signed in on the computer the server runs on. */
export const CliIdZod = z.enum(['grok-build', 'claude-code', 'codex', 'antigravity']);
export type CliId = z.infer<typeof CliIdZod>;

/** Where the design agent gets its AI model from: a command line tool, a key for an API, the user's own server, or `demo`, a script without a model. */
export const ProviderIdZod = z.enum([...CliIdZod.options, 'xai', 'openai', 'anthropic', 'google', 'openrouter', 'custom', 'demo']);
export type ProviderId = z.infer<typeof ProviderIdZod>;

export const AgentProblemCodeZod = z.enum([
    'not_connected',
    'cli_missing',
    'cli_broken',
    'cli_outdated',
    'not_signed_in',
    'sign_in_failed',
    'key_missing',
    'key_refused',
    'no_credit',
    'rate_limited',
    'model_unavailable',
    'tools_unsupported',
    'context_too_long',
    'unreachable',
    'timed_out',
    'provider_failed',
    'not_allowed',
]);
export type AgentProblemCode = z.infer<typeof AgentProblemCodeZod>;

/** Why the design agent cannot work, in words for the user, and what they can do about it. */
export const AgentProblemZod = z.object({
    code: AgentProblemCodeZod,
    title: z.string().min(1).max(80),
    detail: z.string().max(600),
    /** Terminal commands that fix it, in order; empty when none do. */
    steps: z.array(z.string().max(300)).max(8).default([]),
    docsUrl: z.url({ protocol: /^https$/ }).optional(),
    /** What else helps, said after the detail. Apart from it, because a run that failed ends with the detail alone. */
    hint: z.string().max(200).optional(),
});
export type AgentProblem = z.infer<typeof AgentProblemZod>;

/** One way to connect the design agent. */
export const ProviderOptionZod = z.object({
    id: ProviderIdZod,
    name: z.string().min(1).max(40),
    /** What it is, in one line. */
    detail: z.string().max(160),
    /** What the user has to bring. */
    needs: z.enum(['sign-in', 'key', 'address', 'nothing']),
    /** Page of the provider where a user creates a key. */
    keyUrl: z.url({ protocol: /^https$/ }).optional(),
    /** How a key of this provider starts, such as `xai-`. */
    keyHint: z.string().max(20).optional(),
    recommended: z.boolean().optional(),
    /** Its agents can build together: it can lead a team and join the team of another provider. */
    teams: z.boolean().optional(),
    /** The app itself can start the sign-in with `connection.signIn`; otherwise the user signs in with the tool, as `problem.steps` says. */
    canSignIn: z.boolean().optional(),
    /** False when it cannot work here until `problem` is solved. */
    available: z.boolean(),
    problem: AgentProblemZod.optional(),
    /** The tool has not said yet how it stands, so ask again soon. */
    pending: z.boolean().optional(),
});
export type ProviderOption = z.infer<typeof ProviderOptionZod>;

/** What a user sends to connect a provider. A key left out means the stored one of the same provider. */
export const ConnectionInputZod = z
    .object({
        provider: ProviderIdZod,
        apiKey: z
            .string()
            .trim()
            .min(8, 'This key is too short.')
            .max(400, 'This key is too long.')
            .regex(/^[\x21-\x7e]+$/, 'A key has no spaces or special letters.')
            .optional(),
        baseUrl: z
            .url({ protocol: /^https?$/, message: 'Enter an address such as http://localhost:11434/v1.' })
            .max(300)
            .optional(),
        model: ModelIdZod.optional(),
        /** Connects it for agents of a team only, so the provider in use stays. */
        team: z.boolean().optional(),
    })
    .strict();
export type ConnectionInput = z.infer<typeof ConnectionInputZod>;

/** The answer to a check: the models to choose from, the suggested one named, or what is wrong. */
export const ConnectionCheckZod = z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), models: z.array(AgentModelZod), model: ModelIdZod.optional() }),
    z.object({ ok: z.literal(false), problem: AgentProblemZod }),
]);
export type ConnectionCheck = z.infer<typeof ConnectionCheckZod>;

/** A sign-in to a command line tool, as the page has to show it. */
export const SignInZod = z.object({
    provider: CliIdZod,
    url: z.url({ protocol: /^https$/ }),
    /** The user has to type it in on that page. */
    code: z.string().min(1).max(40).optional(),
    /** That page ends with a code, which the user brings back with `connection.finishSignIn`. */
    asksForCode: z.boolean().optional(),
});
export type SignIn = z.infer<typeof SignInZod>;

/** What the page of a sign-in shows at its end. It is worth an account for some minutes, so it is never logged or stored. */
export const SignInCodeZod = z
    .string()
    .trim()
    .min(8)
    .max(4000)
    .regex(/^[\x21-\x7e]+$/);

/** A provider that is connected beside the one in use, for agents of a team or to change to. */
export const OtherConnectionZod = z.object({
    provider: ProviderIdZod,
    /** `server`: the server's operator set it up, so the user cannot remove it. */
    source: z.enum(['own', 'server']),
    model: ModelIdZod.optional(),
    keyEnding: z.string().max(4).optional(),
    baseUrl: z.string().max(300).optional(),
    ready: z.boolean(),
    problem: AgentProblemZod.optional(),
});
export type OtherConnection = z.infer<typeof OtherConnectionZod>;

/** What the design agent of one user runs on. Never carries a key, only its last characters. */
export const ConnectionStatusZod = z.object({
    /** `computer`: TendonAI runs on the user's own computer. `server`: others host it. */
    place: z.enum(['computer', 'server']),
    /** False until the user picks a provider and the server brings none; the app then asks for one. */
    chosen: z.boolean(),
    provider: ProviderIdZod.optional(),
    /** `server`: the server's operator set it up for those who may use it. */
    source: z.enum(['own', 'server']).optional(),
    model: ModelIdZod.optional(),
    /** Last four characters of the user's own key. */
    keyEnding: z.string().max(4).optional(),
    baseUrl: z.string().max(300).optional(),
    /** The provider the server's operator set up, which `remove` goes back to. Absent for a user who may not use it. */
    fallback: ProviderIdZod.optional(),
    /** Whether a run can start. A problem with `ready` is a warning, such as a used-up limit. */
    ready: z.boolean(),
    problem: AgentProblemZod.optional(),
    /** A sign-in to a command line tool that waits for the user in the browser. */
    signIn: SignInZod.optional(),
    /** What else is connected, one per provider. The user's own come first; removing the one in use goes on with the first of them. */
    others: z.array(OtherConnectionZod).default([]),
    options: z.array(ProviderOptionZod),
});
export type ConnectionStatus = z.infer<typeof ConnectionStatusZod>;
