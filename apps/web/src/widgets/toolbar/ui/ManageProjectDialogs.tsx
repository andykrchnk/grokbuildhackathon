import { useState, type FormEvent } from 'react';

import type { DesignRecord } from '@repo/types';
import { checkDesignName, DESIGN_NAME_MAX, useRemoveDesign, useRenameDesign } from '@/entities/workspace';
import { useAccount } from '@/features/sign-in';
import { Banner, BannerDescription, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog';
import { Field, FieldError, FieldLabel } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';

/** What a person chose to do with a project. */
export interface ProjectAction {
    kind: 'rename' | 'delete';
    design: DesignRecord;
}

interface StepProps {
    design: DesignRecord;
    /** Nobody else sees the project. */
    personal: boolean;
    open: boolean;
    onClose: () => void;
}

function RenameForm({ design, rename, onClose }: { design: DesignRecord; rename: ReturnType<typeof useRenameDesign>; onClose: () => void }) {

    const [name, setName] = useState(design.name);

    const check = checkDesignName(name);

    const error = check.ok ? rename.error?.message : check.message;

    function submit(event: FormEvent) {

        event.preventDefault();

        if (!check.ok || !check.name || rename.isPending) return;

        if (check.name === design.name) onClose();
        else rename.mutate({ designId: design.id, name: check.name }, { onSuccess: onClose });
    }

    return (
        <form onSubmit={submit} noValidate>
            <Field data-invalid={error ? true : undefined}>
                <FieldLabel htmlFor="project-name">Name</FieldLabel>
                <Input
                    id="project-name"
                    autoFocus
                    autoComplete="off"
                    aria-invalid={error ? true : undefined}
                    maxLength={DESIGN_NAME_MAX}
                    value={name}
                    onFocus={(event) => event.target.select()}
                    onChange={(event) => {

                        setName(event.target.value);

                        if (rename.isError) rename.reset();
                    }}
                />
                {error && <FieldError errors={[{ message: error }]} />}
            </Field>
            <DialogFooter>
                <Button type="button" variant="secondary" disabled={rename.isPending} onClick={onClose}>
                    Cancel
                </Button>
                <Button type="submit" loading={rename.isPending} disabled={!name.trim()}>
                    Save
                </Button>
            </DialogFooter>
        </form>
    );
}

function RenameProjectDialog({ design, personal, open, onClose }: StepProps) {

    const rename = useRenameDesign();

    const close = () => {

        rename.reset();
        onClose();
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !rename.isPending && close()}>
            <DialogContent size="sm">
                <DialogHeader>
                    <DialogTitle>Rename project</DialogTitle>
                    <DialogDescription>{personal ? 'Only you can see this project.' : 'This project is shared with the team. Everyone on it sees the new name.'}</DialogDescription>
                </DialogHeader>
                <RenameForm design={design} rename={rename} onClose={close} />
            </DialogContent>
        </Dialog>
    );
}

interface DeleteProps {
    onDeleted?: () => void;
    /** Where the focus goes after deleting, when the button that asked for it went with the project. */
    focusAfterDelete?: () => HTMLElement | null;
}

function DeleteProjectDialog({ design, personal, open, onClose, onDeleted, focusAfterDelete }: StepProps & DeleteProps) {

    const remove = useRemoveDesign();

    const close = () => {

        remove.reset();
        onClose();
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !remove.isPending && close()}>
            <DialogContent size="sm" finalFocus={() => (remove.isSuccess && focusAfterDelete?.()) || true}>
                <DialogHeader>
                    <DialogTitle className="pr-8 [overflow-wrap:anywhere]">Delete “{design.name}”?</DialogTitle>
                    <DialogDescription>
                        {personal
                            ? 'This project disappears with its conversation and models. You cannot undo this.'
                            : 'This project is shared with the team. It disappears with its conversation and models for everyone on it. You cannot undo this in the app, but the person who runs the server can bring it back.'}
                    </DialogDescription>
                </DialogHeader>
                {remove.isError && (
                    <Banner status="error" size="compact" role="alert">
                        <BannerTitle>Project not deleted</BannerTitle>
                        <BannerDescription>{remove.error.message}</BannerDescription>
                    </Banner>
                )}
                <DialogFooter>
                    <Button variant="secondary" autoFocus disabled={remove.isPending} onClick={close}>
                        Cancel
                    </Button>
                    <Button
                        variant="destructive"
                        loading={remove.isPending}
                        onClick={() =>
                            remove.mutate(design.id, {
                                onSuccess: () => {

                                    onClose();
                                    onDeleted?.();
                                },
                            })
                        }
                    >
                        Delete project
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** The step an action asks for: a new name, or a yes before a project is deleted. Closed while `action` is null. */
export function ManageProjectDialogs({ action, onClose, ...rest }: { action: ProjectAction | null; onClose: () => void } & DeleteProps) {

    const personal = useAccount()?.role !== 'admin';

    // The dialog keeps its words while it fades out.
    const [shown, setShown] = useState(action);

    if (action && action !== shown) setShown(action);

    if (!shown) return null;

    const step = { design: shown.design, personal, open: action !== null, onClose };

    return shown.kind === 'rename' ? <RenameProjectDialog key={shown.design.id} {...step} /> : <DeleteProjectDialog key={shown.design.id} {...step} {...rest} />;
}
