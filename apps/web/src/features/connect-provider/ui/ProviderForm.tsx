import { useEffect, useId, useRef, type FormEvent } from 'react';
import { ExternalLink } from 'lucide-react';

import type { ConnectionStatus, ProviderOption } from '@repo/types';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Banner, BannerDescription, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';

import { LOCAL_SERVERS, typesModel } from '../model/form';
import { connectionOf } from '../model/problems';
import { useProviderForm } from '../model/provider-form';
import { beforeConnecting, formTitle, keyPlace } from '../model/words';

import { ModelChoice } from './ModelChoice';
import { ProviderProblem } from './ProviderProblem';

/** Keeps password managers of all kinds from storing a secret as a password of this site. */
export const notAPassword = { 'data-1p-ignore': true, 'data-bwignore': true, 'data-lpignore': 'true', 'data-form-type': 'other' };

interface ProviderFormProps {
    status: ConnectionStatus;
    option: ProviderOption;
    /** Connects it for agents of a team, so the provider in use stays. */
    team?: boolean;
    onConnected: () => void;
    onBack: () => void;
}

/** Connects a provider with a key or an address: enter, check for free, pick a model, connect. */
export function ProviderForm({ status, option, team, onConnected, onBack }: ProviderFormProps) {

    const id = useId();

    const { state, busy, stored, doubt, edit, pick, submit } = useProviderForm({ option, status, team, onConnected });

    const { stage, invalid, problem, failure, models } = state;

    const withAddress = option.needs === 'address';

    const loaded = stage === 'checked' || stage === 'saving' || stage === 'done';

    const typed = typesModel(state);

    const keyRef = useRef<HTMLInputElement>(null);

    const addressRef = useRef<HTMLInputElement>(null);

    const modelRef = useRef<HTMLInputElement>(null);

    // The keyboard goes to what has to be changed; on a phone it stays away until it is asked for.
    useEffect(() => {

        if (window.matchMedia('(pointer: coarse)').matches) return;

        (withAddress ? addressRef : keyRef).current?.focus();
    }, [withAddress]);

    const wrong =
        invalid?.field ?? (problem?.code === 'key_refused' || problem?.code === 'key_missing' ? 'apiKey' : typed && problem?.code === 'model_unavailable' ? 'model' : undefined);

    useEffect(() => {

        if (wrong === 'baseUrl') addressRef.current?.focus();

        // Only there when the name is typed.
        if (wrong === 'model') modelRef.current?.focus();

        if (wrong !== 'apiKey') return;
        keyRef.current?.focus();
        // Behind the dots nobody sees that a new key was pasted onto the old one, so it replaces it.
        keyRef.current?.select();
    }, [wrong, state.turn]);

    const messageFor = (field: 'apiKey' | 'baseUrl' | 'model') => (invalid?.field === field ? invalid.message : undefined);

    const words = beforeConnecting(option, { team });

    const picked = models.find((model) => model.id === state.model);

    const submitRef = useRef<HTMLButtonElement>(null);

    /** Whether the button was pressed with the keyboard on it. It is disabled while it works, which drops the focus. */
    const held = useRef(false);

    /** Whether somebody asked for the check that just ended; the one that runs when the form opens leaves the keyboard where it is. */
    const pressed = useRef(false);

    // Without a list, nothing can go on before a model is named.
    const nameless = stage === 'checked' && typed && !state.model;

    useEffect(() => {

        if (busy || !pressed.current) return;
        pressed.current = false;

        if (nameless) modelRef.current?.focus();
        else if (held.current && !wrong) submitRef.current?.focus();
    }, [busy, nameless, wrong]);

    function onSubmit(event: FormEvent) {

        event.preventDefault();
        held.current = document.activeElement === submitRef.current;
        pressed.current = true;
        void submit();
    }

    const said =
        stage === 'checking'
            ? 'Checking'
            : stage === 'saving'
              ? 'Testing the connection'
              : stage === 'checked' && models.length > 0
                ? (models.length === 1 ? '1 model' : models.length + ' models') + ' loaded' + (picked ? '. ' + picked.label + ' is picked.' : '.')
                : '';

    return (
        <form onSubmit={onSubmit} noValidate autoComplete="off" aria-label={formTitle(option)} className="flex min-w-0 flex-col gap-5">
            <FieldGroup>
                {withAddress && (
                    <Field data-invalid={messageFor('baseUrl') ? true : undefined}>
                        <FieldLabel htmlFor={id + 'address'}>Address</FieldLabel>
                        <Input
                            ref={addressRef}
                            id={id + 'address'}
                            type="url"
                            inputMode="url"
                            autoComplete="off"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            readOnly={stage === 'saving' || stage === 'done'}
                            aria-invalid={messageFor('baseUrl') ? true : undefined}
                            value={state.baseUrl}
                            onChange={(event) => edit('baseUrl', event.target.value)}
                        />
                        <div className="flex min-h-7 flex-wrap items-center gap-1">
                            {messageFor('baseUrl') ? (
                                <FieldError errors={[{ message: messageFor('baseUrl') }]} />
                            ) : (
                                LOCAL_SERVERS.map(({ name, baseUrl }) => (
                                    <Button
                                        key={name}
                                        type="button"
                                        variant="ghost"
                                        size="compact"
                                        active={state.baseUrl === baseUrl}
                                        aria-pressed={state.baseUrl === baseUrl}
                                        disabled={busy}
                                        onClick={() => edit('baseUrl', baseUrl)}
                                    >
                                        {name}
                                    </Button>
                                ))
                            )}
                        </div>
                    </Field>
                )}
                <Field data-invalid={wrong === 'apiKey' ? true : undefined}>
                    <div className="flex items-center justify-between gap-3">
                        <FieldLabel htmlFor={id + 'key'}>{withAddress ? 'API key, if it needs one' : 'API key'}</FieldLabel>
                        {option.keyUrl && (
                            <a
                                href={option.keyUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={cn(
                                    'flex items-center gap-1 rounded-sm text-foreground underline decoration-border underline-offset-4 outline-none hover:decoration-current focus-visible:ring-1 focus-visible:ring-(--focus-ring)',
                                    typeClass('caption'),
                                )}
                            >
                                Create a key
                                <span className="sr-only"> at {option.name}, in a new tab</span>
                                <ExternalLink size={12} strokeWidth={1.75} aria-hidden />
                            </a>
                        )}
                    </div>
                    <Input
                        ref={keyRef}
                        id={id + 'key'}
                        type="password"
                        // Neither a name nor a user field next to it: the browser should not take this for a sign-in.
                        autoComplete="off"
                        {...notAPassword}
                        spellCheck={false}
                        readOnly={stage === 'saving' || stage === 'done'}
                        placeholder={stored ? 'Leave empty to keep the key ending in ' + connectionOf(status, option.id)?.keyEnding : option.keyHint && option.keyHint + '…'}
                        aria-invalid={wrong === 'apiKey' ? true : undefined}
                        value={state.apiKey}
                        onChange={(event) => edit('apiKey', event.target.value)}
                    />
                    {messageFor('apiKey') || doubt ? (
                        <FieldError errors={[{ message: messageFor('apiKey') ?? doubt }]} />
                    ) : (
                        <FieldDescription>{keyPlace(status.place)}</FieldDescription>
                    )}
                </Field>
                <Field data-invalid={wrong === 'model' ? true : undefined}>
                    <FieldLabel htmlFor={id + 'model'}>Model</FieldLabel>
                    <ModelChoice
                        id={id + 'model'}
                        loaded={loaded}
                        typed={typed}
                        fieldRef={modelRef}
                        models={models}
                        value={state.model}
                        disabled={busy}
                        invalid={wrong === 'model'}
                        onChange={pick}
                    />
                    {messageFor('model') ? (
                        <FieldError errors={[{ message: messageFor('model') }]} />
                    ) : (
                        <FieldDescription className="min-h-[1lh]">
                            {picked
                                ? picked.detail + (picked.recommended ? (picked.detail ? ', recommended' : 'Recommended') : '')
                                : state.unlisted
                                  ? 'If your server runs but has no list of models, enter the name of one.'
                                  : typed
                                    ? 'This server names no models, so enter one.'
                                    : 'The check loads the models you can use.'}
                        </FieldDescription>
                    )}
                </Field>
            </FieldGroup>
            <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    <Button ref={submitRef} type="submit" loading={busy}>
                        {loaded ? 'Connect' : doubt ? 'Check it anyway' : withAddress ? 'Check the server' : 'Check the key'}
                    </Button>
                    <Button type="button" variant="ghost" onClick={onBack}>
                        Back
                    </Button>
                </div>
                <p className={cn('text-pretty text-muted-foreground', typeClass('caption'))}>
                    {words.cost} {words.data}
                </p>
            </div>
            <span role="status" className="sr-only">
                {said}
            </span>
            {problem && <ProviderProblem problem={problem} leading={false} actions={[{ kind: 'choose', label: 'Choose another provider' }]} onAction={onBack} />}
            {failure && (
                <Banner status="error" size="compact" role="alert">
                    <BannerTitle>That did not work</BannerTitle>
                    <BannerDescription>{failure}</BannerDescription>
                </Banner>
            )}
        </form>
    );
}
