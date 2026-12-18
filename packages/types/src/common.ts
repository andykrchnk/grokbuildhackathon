import { z } from 'zod';

export const IdentifierZod = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
export type Identifier = z.infer<typeof IdentifierZod>;

export class NotImplementedError extends Error {
    constructor(operation: string) {

        super(`${operation} is not implemented`);
        this.name = 'NotImplementedError';
    }
}

export class DesignFormatError extends Error {}
