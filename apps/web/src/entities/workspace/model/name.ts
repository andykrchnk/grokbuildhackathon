import { DESIGN_NAME_MAX, DesignNameZod } from '@repo/types';

export { DESIGN_NAME_MAX };

export type NameCheck = { ok: true; name?: string } | { ok: false; message: string };

/** Trims and checks a design name with the server's own rule. Without a name the first prompt gives one. */
export function checkDesignName(input: string): NameCheck {

    if (!input.trim()) return { ok: true };

    const parsed = DesignNameZod.safeParse(input);

    if (parsed.success) return { ok: true, name: parsed.data };

    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Choose another name.' };
}
