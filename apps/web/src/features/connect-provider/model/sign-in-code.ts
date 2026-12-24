import { SignInCodeZod } from '@repo/types';

/** Reads the pasted code of a sign-in. The tool takes only one try, so what cannot be a code is told here and does not use it up. */
export function readSignInCode(text: string): { code: string } | { message: string } {

    if (!text.trim()) return { message: 'Paste the code from the sign-in page first.' };

    const { data } = SignInCodeZod.safeParse(text);

    return data ? { code: data } : { message: 'This is not the whole code. Copy it again.' };
}
