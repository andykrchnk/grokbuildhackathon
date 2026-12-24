import { z } from 'zod';

export const ServerConfigZod = z.object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3001),
    EXPERIMENTS_ROOT: z.string().min(1).default('experiments'),
    /** First system user ID for the command line tools of the users, far from the users the system already has, such as the one of the CAD compiler. */
    GROK_UID_BASE: z.coerce.number().int().min(10_000).max(4_000_000).default(20_000),
    MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//, 'Expected a mongodb:// or mongodb+srv:// connection string'),
    MONGODB_DB_NAME: z.string().regex(/^[A-Za-z0-9_-]{1,63}$/, 'Expected letters, digits, "_" or "-"'),
});
export type ServerConfig = z.infer<typeof ServerConfigZod>;

/** Thrown before the server accepts traffic. Names variables, never their values. */
export class ConfigError extends Error {
    readonly variables: string[];

    constructor(problems: { variable: string; reason: string }[]) {

        super('Invalid server configuration: ' + problems.map(({ variable, reason }) => `${variable} (${reason})`).join(', '));
        this.name = 'ConfigError';
        this.variables = problems.map(({ variable }) => variable);
    }
}

/** Validates the environment once at startup. Empty strings count as missing. */
export function parseServerConfig(env: Record<string, string | undefined>): ServerConfig {

    const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value.trim() !== ''));

    const result = ServerConfigZod.safeParse(present);

    if (result.success) return result.data;

    const problems = result.error.issues.map((issue) => {

        const variable = String(issue.path[0] ?? 'environment');

        return { variable, reason: present[variable] === undefined ? 'missing' : issue.message };
    });

    throw new ConfigError(problems);
}
