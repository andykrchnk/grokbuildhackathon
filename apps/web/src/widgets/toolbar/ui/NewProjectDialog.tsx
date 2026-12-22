import { useState, type FormEvent } from 'react';

import type { DesignRecord } from '@repo/types';
import { checkDesignName, DESIGN_NAME_MAX, useCreateDesign } from '@/entities/workspace';
import { Banner, BannerDescription, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';

/** Saves a new design, named or not. Stays open with the error when saving fails. */
export function NewProjectDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (design: DesignRecord) => void }) {

    const [name, setName] = useState('');

    const [touched, setTouched] = useState(false);

    const create = useCreateDesign();

    const check = checkDesignName(name);

    const invalid = touched && !check.ok;

    const close = (next: boolean) => {

        if (!next && create.isPending) return;
        onOpenChange(next);

        if (!next) {

            setName('');
            setTouched(false);
            create.reset();
        }
    };

    const submit = (event: FormEvent) => {

        event.preventDefault();
        setTouched(true);

        if (!check.ok || create.isPending) return;

        create.mutate(name, {
            onSuccess: (design) => {

                onCreated(design);
                close(false);
            },
        });
    };

    return (
        <Dialog open={open} onOpenChange={close}>
            <DialogContent size="sm">
                <form onSubmit={submit} noValidate className="flex flex-col gap-5">
                    <DialogHeader>
                        <DialogTitle>New project</DialogTitle>
                        <DialogDescription>A project holds one assembly, its simulated iterations and your conversation with the agent.</DialogDescription>
                    </DialogHeader>
                    <FieldGroup>
                        <Field data-invalid={invalid || undefined}>
                            <FieldLabel htmlFor="new-design-name">
                                Name <span className="text-muted-foreground">(optional)</span>
                            </FieldLabel>
                            <Input
                                id="new-design-name"
                                autoFocus
                                autoComplete="off"
                                placeholder="Worm gear drive"
                                value={name}
                                maxLength={DESIGN_NAME_MAX}
                                aria-invalid={invalid || undefined}
                                onBlur={() => name && setTouched(true)}
                                onChange={(event) => {

                                    setName(event.target.value);

                                    if (create.isError) create.reset();
                                }}
                            />
                            {invalid ? (
                                <FieldError errors={[{ message: check.message }]} />
                            ) : (
                                <FieldDescription>Leave it empty and your first prompt names the project.</FieldDescription>
                            )}
                        </Field>
                    </FieldGroup>
                    {create.isError && (
                        <Banner status="error" size="compact" role="alert">
                            <BannerTitle>Project not saved</BannerTitle>
                            <BannerDescription>{create.error.message}</BannerDescription>
                        </Banner>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="secondary" disabled={create.isPending} onClick={() => close(false)}>
                            Cancel
                        </Button>
                        <Button type="submit" variant="primary" loading={create.isPending}>
                            {create.isError ? 'Try again' : 'Create project'}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
