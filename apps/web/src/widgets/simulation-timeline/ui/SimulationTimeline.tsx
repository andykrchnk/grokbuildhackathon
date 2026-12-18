import { Play, Pause, RotateCcw } from 'lucide-react';

import { useSimulation, playback, duration, iterations, speeds } from '@/entities/simulation';
import { Tool } from '@/shared/components/tool';
import { TooltipGroup } from '@/shared/ui/tooltip';
import { Select, SelectTrigger, SelectItem, SelectContent } from '@/shared/ui/select';
import { Slider } from '@/shared/ui/slider';

export function SimulationTimeline() {

    const { playing, time, speed, iteration } = useSimulation();

    return (
        <section aria-label="Simulation" className="@container shrink-0 border-t bg-panel select-none tabular-nums">
            <div className="flex flex-wrap items-center px-2 py-2 gap-y-1 @[448px]:px-3 @[448px]:gap-1">
                <TooltipGroup>
                    <Tool label={playing ? 'Pause' : 'Play'} onClick={playback.toggle} className="text-foreground">
                        {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
                    </Tool>
                    <Tool label="Reset" onClick={playback.reset}>
                        <RotateCcw />
                    </Tool>
                </TooltipGroup>
                <div className="order-first w-full px-2 @[448px]:order-none @[448px]:w-auto @[448px]:flex-1">
                    <Slider
                        size="compact"
                        className="mb-0"
                        label="Simulation time"
                        showHoverValue={false}
                        showValue={false}
                        min={0}
                        max={duration}
                        value={Number(time.toFixed(2))}
                        step={0.01}
                        onChange={(value) => {

                            if (typeof value === 'number') playback.seek(value);
                        }}
                        fillClassName="bg-fluid-accent/35"
                        thumbColor="var(--fluid-accent)"
                    />
                </div>
                <div className="flex gap-1 items-baseline text-caption whitespace-nowrap">
                    <span className="w-14 text-right font-mono">{time.toFixed(2).padStart(5, '0')} s</span>
                    <span className="hidden @[390px]:inline font-mono text-muted-foreground">/ {duration}.00 s</span>
                </div>
                <div className="ml-auto @[448px]:ml-1">
                    <Select size="compact" value={String(speed)} onValueChange={(value) => playback.changeSpeed(Number(value))}>
                        <SelectTrigger aria-label="Playback speed" variant="borderless" className="min-w-0 w-17 px-1.5" />
                        <SelectContent className="min-w-24">
                            {speeds.map((rate, index) => (
                                <SelectItem index={index} key={rate} value={String(rate)}>
                                    {rate + '×'}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
                <Select
                    size="compact"
                    value={iterations[iteration].label}
                    onValueChange={(value) => {

                        const index = iterations.findIndex((item) => item.label === value);

                        if (index >= 0) playback.load(index);
                    }}
                >
                    <SelectTrigger aria-label="Design iteration" variant="borderless" className="min-w-0 w-26 px-2" />
                    <SelectContent className="min-w-56">
                        {iterations.map(({ label, name }, index) => (
                            <SelectItem index={index} key={label} value={label}>
                                <span className="mr-2 font-mono text-muted-foreground">{label.slice(-2)}</span>
                                {name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
        </section>
    );
}
