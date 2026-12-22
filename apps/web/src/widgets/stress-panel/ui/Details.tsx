import type { StressReport, Vector3 } from '@repo/types';
import { formatNumber, markName, show, units as unitSystems, useStress, type StressUnits } from '@/entities/stress';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/shared/ui/select';
import { Tooltip, TooltipGroup } from '@/shared/ui/tooltip';

import { Heading, Note, Setting, Term, when } from './bits';

import type { ReactNode } from 'react';

const length = ({ x, y, z }: Vector3) => Math.hypot(x, y, z);

const percent = (share: number) => (share > 0 && share < 0.001 ? '< 0.1' : formatNumber(share * 100, 2)) + '%';

function Fact({ name, hint, children }: { name: string; hint?: string; children: ReactNode }) {

    return (
        <div className="flex min-h-6 items-baseline justify-between gap-3">
            <dt className="min-w-0">{hint ? <Term hint={hint}>{name}</Term> : <span className={cn('text-muted-foreground', typeClass('caption'))}>{name}</span>}</dt>
            <dd className={cn('shrink-0 text-right font-mono tabular-nums text-foreground', typeClass('caption'))}>{children}</dd>
        </div>
    );
}

function Facts({ name, children }: { name: string; children: ReactNode }) {

    return (
        <section aria-label={name}>
            <Heading className="mb-0.5">{name}</Heading>
            <dl>{children}</dl>
        </section>
    );
}

/** How much of the part works how hard. Most parts have a lot of material that does almost nothing. */
function Use({ use }: { use: number[] }) {

    const most = Math.max(...use, 1e-9);

    return (
        <section aria-label="How hard the material works">
            <Heading>How hard the material works</Heading>
            <Note>Share of the part, by how much of its strength is in use.</Note>
            <TooltipGroup>
                <ul className="mt-2 flex h-14 items-end gap-0.5 border-b">
                    {use.map((share, band) => {

                        const range = band * 10 + ' to ' + (band + 1) * 10 + '% of its strength';

                        return (
                            <li key={band} className="flex h-full flex-1">
                                <Tooltip content={percent(share) + ' of the part uses ' + range} side="top">
                                    <button
                                        type="button"
                                        aria-label={range + ': ' + percent(share) + ' of the part'}
                                        className="group/bar flex h-full w-full cursor-default items-end rounded-t-[4px]"
                                    >
                                        <span
                                            className="w-full rounded-t-[4px] bg-muted-foreground/70 transition-colors duration-80 group-hover/bar:bg-foreground"
                                            // Even the smallest share leaves a line, so it is not taken for none.
                                            style={{ height: share ? 'max(2px, ' + (share / most) * 100 + '%)' : 0 }}
                                        />
                                    </button>
                                </Tooltip>
                            </li>
                        );
                    })}
                </ul>
            </TooltipGroup>
            <div aria-hidden className={cn('mt-1 flex justify-between font-mono tabular-nums text-muted-foreground', typeClass('caption', 'compact'))}>
                <span>0</span>
                <span>50%</span>
                <span>100%</span>
            </div>
        </section>
    );
}

/** Everything else that was measured, for people who want to check the answer. */
export function Details({ answer }: { answer: StressReport }) {

    const units = useStress((state) => state.units);

    const set = useStress((state) => state.set);

    const { figures, holds, testedAt, author } = answer;

    const { strength, check, stiffnessNPerMm, buckling, frequenciesHz, massG, volumeMm3, reactions, use } = figures;

    return (
        <div className="flex flex-col gap-4">
            <TooltipGroup>
                <Facts name="The part">
                    {stiffnessNPerMm !== undefined && (
                        <Fact name="Stiffness" hint="How much force it takes to bend the part by one unit of length.">
                            {show('stiffness', stiffnessNPerMm, units)}
                        </Fact>
                    )}
                    <Fact name="Buckles at" hint="How many times this load it takes until a slender part suddenly gives way to the side.">
                        {buckling ? (buckling > 1000 ? '> 1000' : formatNumber(buckling)) + '× this load' : 'Never'}
                    </Fact>
                    {frequenciesHz.length > 0 && (
                        <Fact name="Rings at" hint="The lowest frequencies at which the held part shakes on its own. A motor near one of them makes it shake a lot.">
                            {frequenciesHz.map((hertz) => formatNumber(hertz)).join(', ')} Hz
                        </Fact>
                    )}
                    <Fact name="Mass">{show('mass', massG, units)}</Fact>
                    <Fact name="Volume">{show('volume', volumeMm3, units)}</Fact>
                </Facts>
                {reactions.length > 0 && (
                    <Facts name="Holds push back with">
                        {reactions.map(({ hold, forceN, momentNm, touching }) => {

                            const mark = holds.find(({ id }) => id === hold);

                            return (
                                <Fact key={hold} name={mark ? markName(mark) : hold}>
                                    <span className="block">{show('force', length(forceN), units)}</span>
                                    <span className="block text-muted-foreground">{show('torque', length(momentNm), units)}</span>
                                    {touching !== undefined && <span className="block text-muted-foreground">{percent(touching)} touches</span>}
                                </Fact>
                            );
                        })}
                    </Facts>
                )}
                <Facts name={strength.name}>
                    <Fact name="Stiffness of the material" hint="Young's modulus. Steel is about 205 GPa, plastics 2 to 3.">
                        {strength.youngGPa < 1 || units === 'imperial' ? show('stress', strength.youngGPa * 1000, units) : formatNumber(strength.youngGPa) + ' GPa'}
                    </Fact>
                    <Fact
                        name={strength.brittle ? 'Cracks when pulled at' : 'Stays bent from'}
                        hint={strength.brittle ? 'The pull at which it cracks, after what you left of its strength.' : 'The yield strength, after what you left of it.'}
                    >
                        {show('stress', strength.limitMPa, units)}
                    </Fact>
                    {strength.ultimateMPa !== undefined && <Fact name="Tears at">{show('stress', strength.ultimateMPa, units)}</Fact>}
                    {strength.crushMPa !== undefined && <Fact name="Is crushed at">{show('stress', strength.crushMPa, units)}</Fact>}
                </Facts>
                <Use use={use} />
                <Facts name="The calculation">
                    <Fact name="Cells" hint="The part is cut into small cells. More of them give a finer answer.">
                        {formatNumber(check.cells, 6)}
                    </Fact>
                    <Fact name="Cell size">{show('length', check.cellMm, units)}</Fact>
                    <Fact name="Cells across the wall" hint="Below about three the stress in a thin wall is only a rough guide.">
                        {formatNumber(check.across, 2)}
                    </Fact>
                    <Fact name="Change against a coarser grid" hint="How far the highest stress moved when the cells got smaller. A small change means a settled answer.">
                        {percent(check.change)}
                    </Fact>
                    <Fact name="Time">{formatNumber(check.ms / 1000, 2)} s</Fact>
                    <Fact name="Set up by">{author === 'agent' ? 'The agent' : 'You'}</Fact>
                    <Fact name="Tested">{when(testedAt)}</Fact>
                </Facts>
            </TooltipGroup>
            <Note>All of this is for the load as set, wherever the slider stands.</Note>
            <UnitSelect units={units} onChange={(next) => set({ units: next })} />
        </div>
    );
}

function UnitSelect({ units, onChange }: { units: StressUnits; onChange: (units: StressUnits) => void }) {

    return (
        <Setting label="Units" htmlFor="stress-units">
            <Select size="compact" value={units} onValueChange={(next) => onChange(next as StressUnits)}>
                <SelectTrigger id="stress-units" aria-label="Units" className="w-full min-w-0" />
                <SelectContent>
                    {(Object.keys(unitSystems) as StressUnits[]).map((one, index) => (
                        <SelectItem key={one} index={index} value={one}>
                            {unitSystems[one].name}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </Setting>
    );
}
