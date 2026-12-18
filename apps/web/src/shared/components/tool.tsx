import { Button, type ButtonProps } from '@/shared/ui/button';
import { Tooltip } from '@/shared/ui/tooltip';

export function Tool({ label, children, ...props }: ButtonProps & { label: string }) {

    return (
        <Tooltip content={label}>
            <Button variant="ghost" size="icon" aria-label={label} {...props}>
                {children}
            </Button>
        </Tooltip>
    );
}
