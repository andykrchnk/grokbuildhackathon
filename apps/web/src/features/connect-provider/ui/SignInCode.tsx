import { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';

import { env } from '@/shared/config/env';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { CodeBlock } from '@/shared/ui/code-block';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';

import { readSignInCode } from '../model/sign-in-code';
import { beforeEnteringCode } from '../model/words';

import { notAPassword } from './ProviderForm';

// The two sign-ins that need a code: one shows it here for the page of the provider, the other shows it there for here.

/** A code for the page of the provider, with what somebody has to know before they enter it there. `id`: of that text, so the link to the page can say it too. */
export function CodeToEnter({ id, code, name }: { id: string; code: string; name: string }) {

    const words = beforeEnteringCode({ name, app: env.VITE_APP_NAME });

    return (
        <div className="flex flex-col gap-3">
            <CodeBlock code={code} title="Your one-time code" className="rounded-lg">
                <pre>
                    <code className={cn('select-all', typeClass('display'))}>{code}</code>
                </pre>
            </CodeBlock>
            <div id={id} className="flex flex-col gap-3">
                <p className={cn('text-pretty text-foreground', typeClass('body'))}>{words.place}</p>
                <p className={cn('text-pretty text-muted-foreground', typeClass('caption'))}>{words.setting}</p>
            </div>
        </div>
    );
}

interface CodeToBringProps {
    /** Of the form, so the button that sends it can stand with the others. */
    id: string;
    name: string;
    /** The page that ends with the code. Absent when that sign-in is over. */
    url?: string;
    busy: boolean;
    /** Why the last code did not work. */
    refused?: string;
    onSubmit: (code: string) => void;
}

/** The field for the code that the page of the provider ends with. The code lives here and nowhere else, and only until it is sent. */
export function CodeToBring({ id, name, url, busy, refused, onSubmit }: CodeToBringProps) {

    const field = useId();

    const ref = useRef<HTMLInputElement>(null);

    const [text, setText] = useState('');

    /** What the code entered here looks like, from the first change on. Until then the last answer counts. */
    const [entry, setEntry] = useState<{ message?: string }>();

    const over = !url && !busy;

    // It is what comes next, also when a new sign-in takes the place of one that failed.
    useEffect(() => {

        if (over) setText('');
        else ref.current?.focus();
    }, [over, refused]);

    // A new answer counts more than what was typed before it.
    useEffect(() => setEntry(undefined), [refused]);

    const { message } = entry ?? { message: refused };

    return (
        <form
            id={id}
            noValidate
            autoComplete="off"
            onSubmit={(event) => {

                event.preventDefault();

                if (busy || over) return;

                const read = readSignInCode(text);

                if ('message' in read) {

                    setEntry(read);
                    ref.current?.focus();
                } else {

                    setEntry(undefined);
                    onSubmit(read.code);
                }
            }}
        >
            <Field data-invalid={message ? true : undefined}>
                <div className="flex items-center justify-between gap-3">
                    <FieldLabel htmlFor={field}>Code from the sign-in page</FieldLabel>
                    {url && (
                        <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={cn(
                                'flex items-center gap-1 rounded-sm text-foreground underline decoration-border underline-offset-4 outline-none hover:decoration-current focus-visible:ring-1 focus-visible:ring-(--focus-ring)',
                                typeClass('caption'),
                            )}
                        >
                            Open the page
                            <span className="sr-only"> again, in a new tab</span>
                            <ExternalLink size={12} strokeWidth={1.75} aria-hidden />
                        </a>
                    )}
                </div>
                <Input
                    ref={ref}
                    id={field}
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    {...notAPassword}
                    disabled={over}
                    readOnly={busy}
                    aria-invalid={message ? true : undefined}
                    value={text}
                    onChange={(event) => {

                        setEntry({});
                        setText(event.target.value);
                    }}
                />
                {message ? (
                    <FieldError errors={[{ message }]} />
                ) : (
                    <FieldDescription>
                        Used once to sign in {name} on the {env.VITE_APP_NAME} server, not on your computer.
                    </FieldDescription>
                )}
            </Field>
        </form>
    );
}
