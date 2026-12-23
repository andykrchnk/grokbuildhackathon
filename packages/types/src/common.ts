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

/** An AI model ID as the provider names it, e.g. grok-4.7, openai/gpt-6.2-sol or qwen3:8b. */
export const ModelIdZod = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/, 'Expected a model ID');

/** One model the user can pick for the design agent; the provider lists its default first. */
export const AgentModelZod = z.object({
    id: ModelIdZod,
    label: z.string().min(1).max(80),
    /** What the model is for, in a few words. */
    detail: z.string().max(80),
    /** The model to use unless there is a reason not to. */
    recommended: z.boolean().optional(),
    /** A run costs clearly more than with the recommended model. */
    highUsage: z.boolean().optional(),
});
export type AgentModel = z.infer<typeof AgentModelZod>;
