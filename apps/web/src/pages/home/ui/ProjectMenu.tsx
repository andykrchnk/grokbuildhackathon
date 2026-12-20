import { useState } from 'react';
import { Ellipsis, Trash2 } from 'lucide-react';

import type { DesignRecord } from '@repo/types';
import { useDeleteDesign } from '@/entities/workspace';
import { Button } from '@/shared/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogHeader, DialogFooter } from '@/shared/ui/dialog';
import { DropdownMenu, DropdownTrigger, DropdownContent } from '@/shared/ui/dropdown';
import { MenuItem } from '@/shared/ui/menu-item';

export function ProjectMenu({ design, tabbable, onFocus }: { design: DesignRecord; tabbable: boolean; onFocus: () => void }) {

    const [open, setOpen] = useState(false);

    const deletion = useDeleteDesign();

    return (
        <>
            <DropdownMenu>
                <DropdownTrigger
                    tabIndex={tabbable ? 0 : -1}
                    onFocus={onFocus}
                    aria-label={'Project options for ' + design.name}
                    className="absolute right-1.5 bottom-7 grid size-8 place-items-center rounded-lg text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-(--focus-ring) data-[popup-open]:bg-active"
                >
                    <Ellipsis aria-hidden className="size-4" />
                </DropdownTrigger>
                <DropdownContent align="end" className="min-w-40">
                    <MenuItem
                        index={0}
                        label="Delete project"
                        destructive
                        icon={Trash2}
                        onSelect={() => {

                            deletion.reset();
                            setOpen(true);
                        }}
                    />
                </DropdownContent>
            </DropdownMenu>
            <Dialog
                open={open}
                onOpenChange={(next) => {

                    if (!deletion.isPending) setOpen(next);
                }}
            >
                <DialogContent showCloseButton={false}>
                    <DialogHeader>
                        <DialogTitle>Delete project?</DialogTitle>
                        <DialogDescription className="wrap-anywhere">“{design.name}” will be removed for everyone. Its project link will stop working.</DialogDescription>
                    </DialogHeader>
                    {deletion.isError && (
                        <p role="alert" className="text-destructive text-caption">
                            Couldn’t delete this project. Try again.
                        </p>
                    )}
                    <DialogFooter>
                        <Button variant="secondary" disabled={deletion.isPending} onClick={() => setOpen(false)}>
                            Cancel
                        </Button>
                        <Button variant="destructive" loading={deletion.isPending} onClick={() => deletion.mutate(design.id)}>
                            Delete project
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
