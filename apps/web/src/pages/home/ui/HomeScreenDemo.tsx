import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { DesignRecord } from '@repo/types';
import { experimentPreviewKey } from '@/entities/workspace';
import { Elevated } from '@/shared/lib/elevated';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';

import { DEMO_MODELS } from './demo-models';
import { HomeScreen, type HomeScreenProps } from './HomeScreen';

// Development only: HomeScreen with synthetic projects and a switcher for
// every state. Render it in place of a route to review the screen without
// the server.

const MINUTE = 60_000,
    HOUR = 60 * MINUTE,
    DAY = 24 * HOUR;

const SAMPLES: [name: string, agoMs: number, linked: boolean][] = [
    ['Spur gear reducer', 4 * MINUTE, true],
    ['Pinion shaft, keyed revision', 2 * HOUR, true],
    ['Bearing seat clearance study', 26 * HOUR, true],
    ['Motor mount bracket', 3 * DAY, false],
    ['Planetary stage, 4:1', 5 * DAY, true],
    ['Belt tensioner arm', 12 * DAY, false],
    ['Worm drive housing with a long name that needs to truncate on narrow screens', 40 * DAY, true],
    ['Flexure hinge test piece', 95 * DAY, false],
    ['Base plate bolt pattern', 400 * DAY, false],
];

function makeDesigns(): DesignRecord[] {

    const now = Date.now();

    // Shuffled on purpose: HomeScreen sorts by updatedAt itself.
    return SAMPLES.map(([name, ago, linked], index) => ({
        id: `demo-design-${index + 1}`,
        name,
        experimentId: linked ? `demo-experiment-${index + 1}` : undefined,
        createdAt: new Date(now - ago - 30 * DAY).toISOString(),
        updatedAt: new Date(now - ago).toISOString(),
    })).reverse();
}

type DemoState = 'ready' | 'few' | 'empty' | 'loading' | 'error';

const STATES: { id: DemoState; label: string }[] = [
    { id: 'ready', label: 'Many' },
    { id: 'few', label: 'Few' },
    { id: 'empty', label: 'Empty' },
    { id: 'loading', label: 'Loading' },
    { id: 'error', label: 'Error' },
];

export function HomeScreenDemo() {

    const [state, setState] = useState<DemoState>('ready');

    const client = useQueryClient();

    // Seeds the preview cache so the cards render synthetic models without a
    // server. Linked samples without a model read as "No model yet".
    const [designs] = useState(() => {

        const made = makeDesigns();

        for (const design of made) {

            if (!design.experimentId) continue;

            const model = DEMO_MODELS[design.name]?.() ?? null;

            client.setQueryData(experimentPreviewKey(design.experimentId, design.updatedAt), model, { updatedAt: Date.now() + 365 * DAY });
        }

        return made;
    });

    const [last, setLast] = useState('');

    const props: HomeScreenProps = {
        designs: state === 'ready' ? designs : state === 'few' ? designs.slice(-3) : [],
        status: state === 'loading' ? 'loading' : state === 'error' ? 'error' : 'ready',
        onOpen: (id) => setLast(`open ${id}`),
        onCreate: () => setLast('create'),
        onRename: ({ id }) => setLast(`rename ${id}`),
        onDelete: ({ id }) => setLast(`delete ${id}`),
        onRetry: () => {

            setLast('retry');
            setState('loading');
            window.setTimeout(() => setState('ready'), 1200);
        },
    };

    return (
        <>
            <HomeScreen {...props} />
            {/* The demo's own chrome: a floating pill like the page's, kept low. */}
            <Elevated
                offset={2}
                shadowLevel={4}
                role="toolbar"
                aria-label="Demo state"
                className={cn('fixed bottom-3 left-1/2 z-50 flex h-10 -translate-x-1/2 items-center gap-0.5 rounded-xl p-1', typeClass('caption'))}
            >
                {STATES.map(({ id, label }) => (
                    <button
                        key={id}
                        type="button"
                        aria-pressed={state === id}
                        className="h-8 rounded-lg px-2.5 text-muted-foreground hover:bg-hover hover:text-foreground aria-pressed:bg-active aria-pressed:text-foreground"
                        onClick={() => setState(id)}
                    >
                        {label}
                    </button>
                ))}
                {last && <span className="px-2 whitespace-nowrap text-muted-foreground tabular-nums max-sm:hidden">{last}</span>}
            </Elevated>
        </>
    );
}
