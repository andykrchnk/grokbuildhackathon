import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, CircleDot, Gauge, Lock, Move, MoveHorizontal, Plus, RefreshCcw, RotateCw, Trash2, type LucideIcon } from 'lucide-react';

import {
    gradeFor,
    gradeOf,
    grades,
    type AssemblyPart,
    type GradeId,
    type Hold,
    type Load,
    type MeshData,
    type StressPlace,
    type StressReport,
    type StressTest,
    type Vector3,
} from '@repo/types';
import {
    convertLoad,
    forceWays,
    fromField,
    hoverMark,
    markName,
    show,
    sizeOf,
    surfaceAt,
    toField,
    twistWays,
    units as unitSystems,
    useStress,
    vectorOf,
    wayNames,
    wayOf,
    waysOf,
    withSize,
    withWay,
    type Quantity,
    type StressUnits,
    type Way,
} from '@/entities/stress';
import { Tool } from '@/shared/components/tool';
import { fontWeights } from '@/shared/lib/font-weight';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from '@/shared/ui/select';
import { Switch } from '@/shared/ui/switch';
import { TooltipGroup } from '@/shared/ui/tooltip';

import { Heading, Note, Setting } from './bits';
import { NumberField } from './NumberField';

type TestedPart = Pick<AssemblyPart, 'id' | 'material' | 'transform'> & { mesh: MeshData };

const holdKinds: Record<Hold['kind'], { name: string; hint: string; icon: LucideIcon }> = {
    fixed: { name: 'Held still', hint: 'Welded or bolted down. It cannot move at all.', icon: Lock },
    slides: { name: 'Slides', hint: 'It can slide along the face or turn in the hole, but not leave it.', icon: MoveHorizontal },
    rests: { name: 'Rests', hint: 'It only stands there, so it can also lift off.', icon: ArrowDownToLine },
};

const loadKinds: Record<Load['kind'], { name: string; hint: string; icon: LucideIcon }> = {
    force: { name: 'Force', hint: 'Spread evenly over the face.', icon: ArrowUpRight },
    spot: { name: 'Force on a spot', hint: 'Pressed onto one small round spot.', icon: CircleDot },
    pressure: { name: 'Pressure', hint: 'Straight into the face, like air in a tank. A minus pulls.', icon: Gauge },
    torque: { name: 'Twist', hint: 'Turns the face around an axis.', icon: RotateCw },
};

const named: { name: string; ids: GradeId[] }[] = [
    { name: 'Steel', ids: ['steel-s235', 'steel-s355', 'steel-4140', 'stainless-304', 'stainless-316', 'cast-iron'] },
    { name: 'Light metals', ids: ['aluminium-6061', 'aluminium-7075', 'aluminium-5052', 'titanium-2', 'titanium-5', 'magnesium-az31'] },
    { name: 'Plastics', ids: ['abs', 'pla', 'petg', 'nylon', 'acetal', 'polycarbonate', 'acrylic'] },
];

const listed = named.flatMap(({ ids }) => ids);

/** A grade that is added later still finds its place in the menu. */
const gradeGroups = [...named, { name: 'Other', ids: grades.map(({ id }) => id).filter((id) => !listed.includes(id)) }];

/** What a person can know about the place without measuring. Careful round numbers, and said to be assumptions. */
const allowances = [
    { value: 1, name: 'Full strength' },
    { value: 0.7, name: 'Next to welds, 70%' },
    { value: 0.5, name: 'Between print layers, 50%' },
];

const full = 'w-full min-w-0';

function GradeSelect({ id, draft, part, units }: { id: string; draft: StressTest; part: TestedPart; units: StressUnits }) {

    const change = useStress((state) => state.change);

    const own = gradeFor(part.material.name);

    const ordered = gradeGroups.flatMap(({ ids }) => ids);

    return (
        <Select size="compact" value={draft.grade ?? own?.id} onValueChange={(next) => change({ grade: next === own?.id ? undefined : (next as GradeId) })}>
            <SelectTrigger id={id} aria-label="Material" placeholder="Pick a material" className={full} />
            <SelectContent>
                {gradeGroups.map(({ name, ids }) => (
                    <SelectGroup key={name} aria-label={name}>
                        <SelectLabel>{name}</SelectLabel>
                        {ids.map((id) => {

                            const grade = gradeOf(id)!;

                            return (
                                <SelectItem key={id} index={ordered.indexOf(id)} value={id}>
                                    {grade.name + ', ' + show('stress', grade.limitMPa, units)}
                                </SelectItem>
                            );
                        })}
                    </SelectGroup>
                ))}
            </SelectContent>
        </Select>
    );
}

function AllowanceSelect({ id, allowance = 1 }: { id: string; allowance: number | undefined }) {

    const change = useStress((state) => state.change);

    // The agent may have set a share that is none of ours.
    const options = allowances.some(({ value }) => value === allowance) ? allowances : [...allowances, { value: allowance, name: 'Custom, ' + Math.round(allowance * 100) + '%' }];

    return (
        <Select size="compact" value={String(allowance)} onValueChange={(next) => change({ allowance: next === '1' ? undefined : Number(next) })}>
            <SelectTrigger id={id} aria-label="Strength left" className={full} />
            <SelectContent>
                {options.map(({ value, name }, index) => (
                    <SelectItem key={value} index={index} value={String(value)}>
                        {name}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

/** A direction as three numbers along the axes of the part. */
function VectorFields({
    label,
    vector,
    quantity,
    units,
    onChange,
}: {
    label: string;
    vector: Vector3;
    quantity: Quantity;
    units: StressUnits;
    onChange: (vector: Vector3) => void;
}) {

    /** All zeros on the way from one axis to another. The load keeps its last direction until there is a new one. */
    const [nowhere, setNowhere] = useState(false);

    const shown = nowhere ? { x: 0, y: 0, z: 0 } : vector;

    return (
        <div>
            <div role="group" aria-label={label} className="grid grid-cols-3 gap-1.5">
                {(['x', 'y', 'z'] as const).map((axis) => (
                    <NumberField
                        key={axis}
                        label={label + ' along ' + axis}
                        value={toField(quantity, shown[axis], units)}
                        unit={axis}
                        onChange={(value) => {

                            const next = { ...shown, [axis]: fromField(quantity, value ?? 0, units) };

                            const isSomewhere = Boolean(next.x || next.y || next.z);

                            setNowhere(!isSomewhere);

                            if (isSomewhere) onChange(next);
                        }}
                    />
                ))}
            </div>
            {nowhere && <Note className="mt-1">One of them has to be other than 0.</Note>}
        </div>
    );
}

/** The kinds a load had before, so that trying another kind loses nothing. */
type Past = Map<string, Partial<Record<Load['kind'], Load>>>;

function LoadFields({
    load,
    part,
    place,
    partMm,
    past,
    units,
    sizeRef,
}: {
    load: Load;
    part: TestedPart;
    /** Where it really acts, known once the test has run. */
    place: StressPlace | undefined;
    partMm: number;
    past: Past;
    units: StressUnits;
    sizeRef: (field: HTMLInputElement | null) => void;
}) {

    const id = useId();

    const change = useStress((state) => state.change);

    /** What the person picked last. On a top face down and push are the same direction. */
    const [chosen, setChosen] = useState<Way | 'custom' | undefined>();

    // A changed kind has other keys, so the load is replaced and not merged.
    const replace = (next: Load) => {

        const { draft } = useStress.getState();

        if (draft) change({ loads: draft.loads.map((one) => (one.id === load.id ? next : one)) });
    };

    const vector = vectorOf(load);

    const quantity: Quantity = load.kind === 'pressure' ? 'stress' : load.kind === 'torque' ? 'torque' : 'force';

    const size = load.kind === 'pressure' ? load.pressureMPa : Math.hypot(vector!.x, vector!.y, vector!.z);

    const kind = load.kind === 'torque' ? 'torque' : 'force';

    const at = load.on[0]!;

    // A twist wants the middle line of a shaft as soon as it is picked, long before the test runs.
    const spot = useMemo(() => {

        const found = surfaceAt(part.mesh, at);

        return { normal: place?.normal ?? found.normal, axis: place?.axis ?? found.axis };
    }, [place, part.mesh, at]);

    const ways = waysOf(part.transform.rotation, spot.normal, spot.axis);

    const way = vector && wayOf(vector, kind, ways, chosen);

    const options: readonly Way[] = (kind === 'torque' ? twistWays : forceWays).filter((one) => ways[one]);

    const convert = (next: Load['kind']) => {

        const known = past.get(load.id) ?? {};

        past.set(load.id, { ...known, [load.kind]: load });
        setChosen(undefined);

        const before = known[next];

        // It may have moved since it was last of that kind.
        replace(before && JSON.stringify(before.on) === JSON.stringify(load.on) ? before : convertLoad(load, next, { ...spot, partMm }));
    };

    return (
        <>
            <Setting label="Kind" htmlFor={id + 'kind'}>
                <Select size="compact" value={load.kind} onValueChange={(next) => convert(next as Load['kind'])}>
                    <SelectTrigger id={id + 'kind'} aria-label="Kind of load" className={full} />
                    <SelectContent>
                        {(Object.keys(loadKinds) as Load['kind'][]).map((one, index) => (
                            <SelectItem key={one} index={index} value={one} icon={loadKinds[one].icon}>
                                {loadKinds[one].name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </Setting>
            <Note className="-mt-0.5">{loadKinds[load.kind].hint}</Note>
            <Setting label="Size" htmlFor={id + 'size'}>
                <NumberField
                    ref={sizeRef}
                    id={id + 'size'}
                    label="Size"
                    value={toField(quantity, size, units)}
                    unit={unitSystems[units].of[quantity].name}
                    min={load.kind === 'pressure' ? undefined : 1e-9}
                    onChange={(value) => {

                        if (!value) return;

                        const next = fromField(quantity, value, units);

                        replace(load.kind === 'pressure' ? { ...load, pressureMPa: next } : withSize(load, next));
                    }}
                />
            </Setting>
            {load.kind === 'spot' && (
                <Setting label="Spot width" htmlFor={id + 'spot'}>
                    <NumberField
                        id={id + 'spot'}
                        label="Spot width"
                        value={toField('length', load.radiusMm * 2, units)}
                        unit={unitSystems[units].of.length.name}
                        min={1e-9}
                        onChange={(value) => value && replace({ ...load, radiusMm: fromField('length', value, units) / 2 })}
                    />
                </Setting>
            )}
            {vector && (
                <Setting label="Direction" htmlFor={id + 'way'}>
                    <div className="flex min-w-0 gap-1">
                        <div className="min-w-0 flex-1">
                            <Select
                                size="compact"
                                value={way}
                                onValueChange={(next) => {

                                    setChosen(next as Way | 'custom');

                                    if (next !== 'custom') replace(withWay(load, ways[next as Way]!));
                                }}
                            >
                                <SelectTrigger id={id + 'way'} aria-label="Direction" className={full} />
                                <SelectContent>
                                    {[...options, 'custom' as const].map((one, index) => (
                                        <SelectItem key={one} index={index} value={one}>
                                            {wayNames[one]}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        {kind === 'torque' && (
                            <Tool label="Turn the other way" size="icon-compact" onClick={() => replace(withWay(load, { x: -vector.x, y: -vector.y, z: -vector.z }))}>
                                <RefreshCcw />
                            </Tool>
                        )}
                    </div>
                </Setting>
            )}
            {vector && way === 'custom' && (
                <VectorFields
                    label={kind === 'torque' ? 'Twist' : 'Force'}
                    vector={vector}
                    quantity={quantity}
                    units={units}
                    onChange={(next) => replace(load.kind === 'torque' ? { ...load, torque: next } : { ...(load as Extract<Load, { kind: 'force' | 'spot' }>), force: next })}
                />
            )}
        </>
    );
}

function HoldFields({ hold }: { hold: Hold }) {

    const id = useId();

    const changeMark = useStress((state) => state.changeMark);

    return (
        <>
            <Setting label="Kind" htmlFor={id}>
                <Select size="compact" value={hold.kind} onValueChange={(kind) => changeMark(hold.id, { kind: kind as Hold['kind'] })}>
                    <SelectTrigger id={id} aria-label="Kind of hold" className={full} />
                    <SelectContent>
                        {(Object.keys(holdKinds) as Hold['kind'][]).map((one, index) => (
                            <SelectItem key={one} index={index} value={one} icon={holdKinds[one].icon}>
                                {holdKinds[one].name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </Setting>
            <Note className="-mt-0.5">{holdKinds[hold.kind].hint}</Note>
        </>
    );
}

interface RowProps {
    mark: Hold | Load;
    part: TestedPart;
    answer: StressReport | undefined;
    partMm: number;
    past: Past;
    units: StressUnits;
}

const isLoad = (mark: Hold | Load): mark is Load => mark.kind in loadKinds;

/** One hold or load: a line to scan, and its settings under it while it is picked here or in the viewer. */
function MarkRow({ mark, part, answer, partMm, past, units }: RowProps) {

    const isOpen = useStress((state) => state.picked === mark.id);

    const { set, removeMark } = useStress.getState();

    const row = useRef<HTMLDivElement>(null);

    const size = useRef<HTMLInputElement | null>(null);

    /** Picked with this row, so the focus is where it should be. */
    const isOwn = useRef(false);

    useEffect(() => {

        if (!isOpen) {

            isOwn.current = false;

            return;
        }

        if (isOwn.current) return;

        // Picked in the viewer: bring its settings up and make its size ready to type.
        const show = () => row.current?.scrollIntoView({ block: 'nearest' });

        const frame = requestAnimationFrame(() => {

            show();

            if (!window.matchMedia('(pointer: coarse)').matches) size.current?.focus({ preventScroll: true });
        });

        // The section may still be opening around it, so its lower end is only there after that.
        const later = window.setTimeout(show, 320);

        return () => {

            cancelAnimationFrame(frame);
            window.clearTimeout(later);
        };
    }, [isOpen]);

    const known = answer && [...answer.holds, ...answer.loads].find((one) => one.id === mark.id);

    const isStill = known && JSON.stringify(known.on) === JSON.stringify(mark.on);

    const place = isStill ? answer.figures.places.find((one) => one.id === mark.id) : undefined;

    const kinds = { ...holdKinds, ...loadKinds };

    const { icon: Icon, name: kindName } = kinds[mark.kind];

    const name = markName(mark);

    const type = isLoad(mark) ? 'load' : 'hold';

    return (
        <div
            ref={row}
            className={cn('scroll-my-2 rounded-lg transition-colors duration-80', isOpen ? 'bg-hover' : 'hover:bg-hover')}
            onPointerEnter={() => hoverMark(mark.id)}
            onPointerLeave={() => hoverMark(null)}
        >
            <button
                type="button"
                aria-expanded={isOpen}
                className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left pointer-coarse:h-9"
                onClick={() => {

                    isOwn.current = true;
                    set({ picked: isOpen ? null : mark.id });
                }}
                onFocus={() => hoverMark(mark.id)}
                onBlur={() => hoverMark(null)}
            >
                <Icon size={14} className={cn('shrink-0', isOpen ? 'text-foreground' : 'text-muted-foreground')} />
                <span
                    className={cn('min-w-0 flex-1 truncate text-foreground', typeClass('body', 'compact'))}
                    style={{ fontVariationSettings: isOpen ? fontWeights.semibold : fontWeights.normal }}
                >
                    {name}
                    {place && name !== place.name && <span className="text-muted-foreground"> · {place.name}</span>}
                </span>
                <span className={cn('shrink-0 text-muted-foreground', typeClass('caption'), isLoad(mark) && 'font-mono tabular-nums')}>
                    {isLoad(mark) ? sizeOf(mark, units) : name !== kindName && kindName}
                </span>
            </button>
            {isOpen && (
                <div className="flex flex-col gap-1.5 px-2 pt-0.5 pb-2">
                    {isLoad(mark) ? (
                        <LoadFields load={mark} part={part} place={place} partMm={partMm} past={past} units={units} sizeRef={(field) => void (size.current = field)} />
                    ) : (
                        <HoldFields hold={mark} />
                    )}
                    <div className="-mx-1 flex justify-between pt-0.5">
                        <Button variant="ghost" size="compact" leadingIcon={Move} onClick={() => set({ placing: { type, id: mark.id } })}>
                            Move
                        </Button>
                        <Button variant="ghost" size="compact" leadingIcon={Trash2} onClick={() => removeMark(mark.id)}>
                            Remove
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}

function Marks({ type, marks, empty, ...props }: { type: 'hold' | 'load'; marks: (Hold | Load)[]; empty: string } & Omit<RowProps, 'mark'>) {

    const placing = useStress((state) => state.placing);

    const set = useStress((state) => state.set);

    const isPlacing = placing?.type === type && !placing.id;

    return (
        <section aria-label={type === 'hold' ? 'Holds' : 'Loads'} className="flex flex-col gap-0.5">
            <div className="flex h-7 items-center justify-between">
                <Heading>{type === 'hold' ? 'Holds' : 'Loads'}</Heading>
                {/* The calculation takes twelve of each. */}
                <Button
                    variant="ghost"
                    size="compact"
                    leadingIcon={Plus}
                    className="-mr-2"
                    aria-pressed={isPlacing}
                    disabled={marks.length >= 12}
                    onClick={() => set({ placing: isPlacing ? null : { type }, picked: null })}
                >
                    {type === 'hold' ? 'Add hold' : 'Add load'}
                </Button>
            </div>
            {marks.length ? (
                <div className="-mx-2 flex flex-col gap-0.5">
                    {marks.map((mark) => (
                        <MarkRow key={mark.id} mark={mark} {...props} />
                    ))}
                </div>
            ) : (
                <Note>{empty}</Note>
            )}
        </section>
    );
}

const EARTH = 9.81;

/** Everything that decides the answer: the material, the limits, what holds the part and what pushes on it. */
export function Setup({
    draft,
    part,
    answer,
    isSaved,
    onRemove,
}: {
    draft: StressTest;
    part: TestedPart;
    answer: StressReport | undefined;
    isSaved: boolean;
    onRemove: () => Promise<void>;
}) {

    const id = useId();

    const change = useStress((state) => state.change);

    const units = useStress((state) => state.units);

    /** The direction of the weight, for when it is switched on again. */
    const gravity = useRef(draft.gravity);

    useEffect(() => {

        if (draft.gravity) gravity.current = draft.gravity;
    }, [draft.gravity]);

    const [past] = useState<Past>(() => new Map());

    const [name, setName] = useState<string | null>(null);

    const [isAsking, setIsAsking] = useState(false);

    const partMm = useMemo(() => {

        const size = (axis: 'x' | 'y' | 'z') => {

            let low = Infinity,
                high = -Infinity;

            for (const point of part.mesh.vertices) {

                low = Math.min(low, point[axis]);
                high = Math.max(high, point[axis]);
            }

            return high - low;
        };

        return Math.max(size('x'), size('y'), size('z')) * 1000;
    }, [part.mesh]);

    const grade = draft.grade ? gradeOf(draft.grade) : gradeFor(part.material.name);

    const rows = { part, answer, partMm, past, units };

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
                <Setting label="Material" htmlFor={id + 'grade'}>
                    <GradeSelect id={id + 'grade'} draft={draft} part={part} units={units} />
                </Setting>
                {grade ? grade.note && <Note>{grade.note}.</Note> : <Note>The name “{part.material.name}” does not say how strong it is.</Note>}
                <Setting label="Strength left" htmlFor={id + 'allowance'}>
                    <AllowanceSelect id={id + 'allowance'} allowance={draft.allowance} />
                </Setting>
                {draft.allowance !== undefined && <Note>A careful assumption, not a measurement.</Note>}
                <Setting label="Required safety" htmlFor={id + 'safety'}>
                    <NumberField
                        id={id + 'safety'}
                        label="Required safety factor"
                        value={draft.requiredSafety}
                        unit="×"
                        min={1}
                        max={100}
                        onChange={(value) => value && change({ requiredSafety: value })}
                    />
                </Setting>
                <Setting label="Deflection limit" htmlFor={id + 'deflection'}>
                    <NumberField
                        id={id + 'deflection'}
                        label="Deflection limit"
                        placeholder="No limit"
                        optional
                        value={draft.maxDeflectionMm && toField('length', draft.maxDeflectionMm, units)}
                        unit={unitSystems[units].of.length.name}
                        min={1e-9}
                        onChange={(value) => change({ maxDeflectionMm: value && fromField('length', value, units) })}
                    />
                </Setting>
                <Switch
                    size="compact"
                    className="-mx-2"
                    label="Carries its own weight"
                    checked={Boolean(draft.gravity)}
                    onToggle={() => {

                        const { down } = waysOf(part.transform.rotation, undefined);

                        change({ gravity: draft.gravity ? undefined : (gravity.current ?? { x: down!.x * EARTH, y: down!.y * EARTH, z: down!.z * EARTH }) });
                    }}
                />
            </div>
            <TooltipGroup>
                <Marks type="hold" marks={draft.holds} empty="Nothing holds the part yet." {...rows} />
                <Marks type="load" marks={draft.loads} empty={draft.gravity ? 'Only its own weight pulls on it.' : 'Nothing pushes on the part yet.'} {...rows} />
            </TooltipGroup>
            <div className="flex flex-col gap-1.5 border-t pt-3">
                <Setting label="Name" htmlFor={id + 'name'}>
                    <Input
                        id={id + 'name'}
                        size="compact"
                        maxLength={80}
                        value={name ?? draft.name}
                        className="w-full"
                        onChange={(event) => {

                            setName(event.currentTarget.value);

                            if (event.currentTarget.value.trim()) change({ name: event.currentTarget.value.trim() });
                        }}
                        onBlur={() => setName(null)}
                        onKeyDown={(event) => (event.key === 'Enter' || event.key === 'Escape') && event.currentTarget.blur()}
                    />
                </Setting>
                {isSaved && (
                    <div className="-mx-2 flex h-7 items-center gap-1">
                        {isAsking ? (
                            <>
                                <span className={cn('min-w-0 flex-1 truncate pl-2 text-foreground', typeClass('body', 'compact'))}>Delete this test?</span>
                                <Button autoFocus variant="ghost" size="compact" onClick={() => setIsAsking(false)}>
                                    Keep it
                                </Button>
                                <Button variant="secondary" size="compact" onClick={() => void onRemove().finally(() => setIsAsking(false))}>
                                    Delete
                                </Button>
                            </>
                        ) : (
                            <Button variant="ghost" size="compact" leadingIcon={Trash2} onClick={() => setIsAsking(true)}>
                                Delete test
                            </Button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}
