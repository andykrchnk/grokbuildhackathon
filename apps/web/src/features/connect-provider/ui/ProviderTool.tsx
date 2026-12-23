import { Plug } from 'lucide-react';

import { Tool } from '@/shared/components/tool';
import { cn } from '@/shared/lib/utils';
import { badgeColors } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Tooltip } from '@/shared/ui/tooltip';

import { openProviderDialog } from '../model/dialog';
import { useConnection } from '../model/connection';
import { currentName } from '../model/words';

/** The plug, with a dot once something needs the user. */
function PlugIcon({ alert }: { alert: boolean }) {

    return (
        <span className="relative flex">
            <Plug className="size-4" />
            {alert && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full" style={{ backgroundColor: badgeColors.amber }} />}
        </span>
    );
}

interface ProviderToolProps {
    /** Says the name instead of only showing the plug, where nothing next to it does. */
    named?: boolean;
    size?: 'icon' | 'icon-compact';
    className?: string;
}

/** Opens the dialog from a toolbar. The demo always says that it is one. */
export function ProviderTool({ named = false, size = 'icon', className }: ProviderToolProps) {

    const { status, blocked, offline } = useConnection();

    const name = status && currentName(status);

    const demo = status?.provider === 'demo';

    const alert = blocked && !offline;

    const label = !name ? 'Choose an AI provider' : alert ? 'AI provider: ' + name + ', needs attention' : 'AI provider: ' + name;

    if (!demo && !(named && status))
        return (
            <Tool label={label} size={size} className={className} aria-haspopup="dialog" onClick={() => openProviderDialog()}>
                <PlugIcon alert={alert} />
            </Tool>
        );

    return (
        <Tooltip content={demo ? 'This is the demo. Connect an AI provider' : label}>
            <Button
                variant="ghost"
                size="compact"
                leadingIcon={Plug}
                aria-haspopup="dialog"
                aria-label={demo ? 'Demo. Connect an AI provider' : label}
                className={cn('min-w-0', className)}
                onClick={() => openProviderDialog()}
            >
                {demo ? 'Demo' : (name ?? 'Choose an AI')}
            </Button>
        </Tooltip>
    );
}
