import { describe, expect, test } from 'bun:test';

import { ConfigError, parseServerConfig } from './config.ts';

const validEnv = { MONGODB_URI: 'mongodb://synthetic-user:synthetic-password@db.invalid:27017/spacexai', MONGODB_DB_NAME: 'spacexai' };

function configError(env: Record<string, string | undefined>) {

    try {

        parseServerConfig(env);
    } catch (error) {

        if (error instanceof ConfigError) return error;
        throw error;
    }

    throw new Error('Expected a ConfigError');
}

describe('server config', () => {

    test('accepts a complete environment and applies defaults', () => {

        expect(parseServerConfig(validEnv)).toEqual({ ...validEnv, PORT: 3001, EXPERIMENTS_ROOT: 'experiments', GROK_UID_BASE: 20_000 });
        expect(parseServerConfig({ ...validEnv, PORT: '4100' }).PORT).toBe(4100);
    });

    test('names every missing variable, treating blanks as missing', () => {

        const error = configError({ MONGODB_URI: undefined, MONGODB_DB_NAME: '  ' });

        expect(error.variables.sort()).toEqual(['MONGODB_DB_NAME', 'MONGODB_URI']);
        expect(error.message).toContain('MONGODB_URI (missing)');
        expect(error.message).toContain('MONGODB_DB_NAME (missing)');
    });

    test('rejects invalid values without printing them', () => {

        const error = configError({
            ...validEnv,
            MONGODB_URI: 'postgres://synthetic-user:synthetic-password@db.invalid',
            MONGODB_DB_NAME: 'bad/name',
            PORT: '70000',
            GROK_UID_BASE: '0',
        });

        expect(error.variables.sort()).toEqual(['GROK_UID_BASE', 'MONGODB_DB_NAME', 'MONGODB_URI', 'PORT']);
        expect(error.message).not.toContain('synthetic-password');
        expect(error.message).not.toContain('bad/name');
        expect(error.message).not.toContain('70000');
    });
});
