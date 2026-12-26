import { useEffect, useRef, useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import { Plus, UserCog, X } from 'lucide-react';

import { AGENT_NOTE_MAX, LEAD, MAX_SPECIALISTS, type SpecialistRole, type TeamAgent } from '@repo/types';
import { roleIcon } from '@/entities/team';
import { useConnection } from '@/features/connect-provider';
import {
    aiGroups,
    checkAgents,
    hasRoom,
    paceOf,
    suggestAgent,
    useAgentModels,
    useSaveTeam,
    useTeamToEdit,
    withRole,
    type AgentProblems,
    type AiGroup,
} from '@/features/send-prompt';
import { useAccount } from '@/features/sign-in';
import { Tool } from '@/shared/components/tool';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/shared/ui/banner';
import { Button } from '@/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog';
import { Field, FieldError } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/shared/ui/select';
import { Skeleton } from '@/shared/ui/skeleton';
import { Textarea } from '@/shared/ui/textarea';

import { AgentAi } from './TeamAi';

// Who builds with the lead. Without anybody here the lead chooses for itself.

const duties: Record<SpecialistRole, string> = {
    modeler: 'Builds parts',
    mechanism: 'Builds what moves',
    tester: 'Tests the design',
    reviewer: 'Reviews the design',
};

const roles = Object.keys(duties) as SpecialistRole[];

const caption = cn('text-muted-foreground', typeClass('caption'));

/** One row of the form. The key stays while the name is typed. */
type Draft = TeamAgent & { key: string };

interface AgentCardProps {
    agent: Draft;
    /** Its place in the list, from 1. */
    place: number;
    others: readonly TeamAgent[];
    /** What it can run on. */
    groups: readonly AiGroup[];
    problem?: AgentProblems;
    /** Just added, so its name can be typed at once. */
    fresh: boolean;
    onChange: (agent: Draft) => void;
    onRemove: () => void;
}

function AgentCard({ agent, place, others, groups, problem, fresh, onChange, onRemove }: AgentCardProps) {

    const Icon = roleIcon(agent.role);

    const called = agent.name.trim() || 'this agent';

    return (
        <motion.li
            initial={fresh ? { opacity: 0 } : false}
            animate={{ opacity: 1 }}
            transition={spring.moderate}
            className="flex flex-col gap-2 rounded-xl border border-border p-3"
        >
            <Field data-invalid={problem?.name ? true : undefined}>
                <div className="flex items-center gap-2">
                    <Icon aria-hidden size={16} strokeWidth={1.75} className="mx-1 shrink-0 text-muted-foreground" />
                    <Input
                        autoFocus={fresh}
                        autoComplete="off"
                        aria-label={'Name of agent ' + place}
                        aria-invalid={problem?.name ? true : undefined}
                        placeholder="Name"
                        maxLength={40}
                        value={agent.name}
                        onFocus={(event) => event.target.select()}
                        onChange={(event) => onChange({ ...agent, name: event.target.value })}
                        className="min-w-0 flex-1"
                    />
                    <Tool type="button" label={'Remove ' + called} size="icon-sm" className="shrink-0" onClick={onRemove}>
                        <X />
                    </Tool>
                </div>
                {problem?.name && <FieldError>{problem.name}</FieldError>}
            </Field>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Select value={agent.role} onValueChange={(role) => onChange(withRole(agent, role as SpecialistRole, others))}>
                    <SelectTrigger aria-label={'What ' + called + ' does'} className="w-full min-w-0" />
                    <SelectContent>
                        {roles.map((role, index) => (
                            <SelectItem key={role} index={index} value={role} icon={roleIcon(role)}>
                                {duties[role]}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <AgentAi agent={{ ...agent, name: called }} groups={groups} onChange={(choice) => onChange({ ...agent, ...choice })} />
            </div>
            <Field data-invalid={problem?.note ? true : undefined}>
                <Textarea
                    aria-label={'What ' + called + ' should keep in mind'}
                    aria-invalid={problem?.note ? true : undefined}
                    placeholder="What it should keep in mind, for example “aluminum profiles, no welding” (optional)"
                    maxLength={AGENT_NOTE_MAX}
                    rows={2}
                    value={agent.note ?? ''}
                    onChange={(event) => onChange({ ...agent, note: event.target.value })}
                    className="min-h-14"
                />
                {problem?.note && <FieldError>{problem.note}</FieldError>}
            </Field>
        </motion.li>
    );
}

function TeamHeader() {

    const offers = useAgentModels();

    const account = useAccount();

    return (
        <DialogHeader className="mb-0 shrink-0 px-6 pt-6 pr-14 pb-4">
            <DialogTitle>Your team</DialogTitle>
            <DialogDescription className="text-pretty">
                Who builds with the lead while Team is on, in all your projects. Each agent can run on another AI. {paceOf(offers)}
                {account && ' The team is saved with your account.'}
            </DialogDescription>
        </DialogHeader>
    );
}

interface TeamFormProps {
    saved: readonly TeamAgent[];
    /** A newer team may still arrive, so nothing can be changed yet. */
    waiting: boolean;
    save: ReturnType<typeof useSaveTeam>;
    onClose: () => void;
}

function TeamForm({ saved, waiting, save, onClose }: TeamFormProps) {

    const { selected, ...offers } = useAgentModels();

    const { status } = useConnection();

    // An agent whose AI is not connected shows as one that runs like the lead, and saving does not forget its AI.
    const asSaved = saved.map((agent, index): Draft => ({ ...agent, key: 'saved ' + index }));

    /** Undefined until something changes, so a team that was saved on another device meanwhile shows up here. */
    const [edited, setEdited] = useState<Draft[]>();

    const agents = edited ?? asSaved;

    const [fresh, setFresh] = useState<string>();

    /** Problems show from the first try to save on, not while the first name is typed. */
    const [tried, setTried] = useState(false);

    const form = useRef<HTMLFormElement>(null);

    const adding = useRef<HTMLButtonElement>(null);

    const saving = useRef<HTMLButtonElement>(null);

    // The window closes with what was sent, so a change in the meantime would be lost.
    const locked = waiting || save.isPending;

    // The lock took the focus away. This runs once the lock is gone, so the button can take it.
    useEffect(() => {

        if (save.isError) saving.current?.focus();
    }, [save.isError]);

    const check = checkAgents(agents);

    const problems = tried && !check.ok ? check.problems : [];

    const groups = aiGroups(offers, status);

    // Named only where there is more than one.
    const leadAi = groups.find((group) => group.leads)?.name;

    const LeadIcon = roleIcon('lead');

    const full = !hasRoom(agents);

    // The button that was pressed is gone, and in a full team this one can only take the focus after the change.
    const focusAdding = () => requestAnimationFrame(() => adding.current?.focus());

    function change(next: (now: Draft[]) => Draft[]) {

        setEdited((now) => next(now ?? asSaved));

        if (save.isError) save.reset();
    }

    function add() {

        const agent = { ...suggestAgent(agents), key: crypto.randomUUID() };

        change((now) => [...now, agent]);
        setFresh(agent.key);
    }

    function submit(event: FormEvent) {

        event.preventDefault();

        if (!check.ok) {

            setTried(true);
            requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());

            return;
        }

        if (!locked) save.mutate(check.agents, { onSuccess: onClose });
    }

    return (
        <form ref={form} noValidate onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
            <TeamHeader />
            <div inert={locked} className="scroll-fade flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pt-1 pb-2">
                <div className="flex items-center gap-2 rounded-xl bg-hover p-3">
                    <LeadIcon aria-hidden size={16} strokeWidth={1.75} className="mx-1 shrink-0 text-muted-foreground" />
                    <div className="flex min-w-0 flex-1 flex-col">
                        <span className={typeClass('body')}>{LEAD}</span>
                        <span className={caption}>Plans the design, hands out the work and answers you</span>
                    </div>
                    {(selected || leadAi) && (
                        <span className={cn('flex max-w-2/5 shrink-0 flex-col items-end', caption)}>
                            {selected && <span className="max-w-full truncate">{selected.label}</span>}
                            {leadAi && <span className="max-w-full truncate">{leadAi}</span>}
                        </span>
                    )}
                </div>
                {agents.length > 0 ? (
                    <ul aria-label="Agents" className="flex flex-col gap-3">
                        {agents.map((agent, index) => (
                            <AgentCard
                                key={agent.key}
                                agent={agent}
                                place={index + 1}
                                others={agents.filter((other) => other !== agent)}
                                groups={groups}
                                problem={problems[index]}
                                fresh={agent.key === fresh}
                                onChange={(next) => change((now) => now.map((other) => (other.key === next.key ? next : other)))}
                                onRemove={() => {

                                    change((now) => now.filter((other) => other.key !== agent.key));
                                    focusAdding();
                                }}
                            />
                        ))}
                    </ul>
                ) : (
                    <p className={cn('px-1 text-pretty', caption)}>Nobody is here yet, so the lead chooses who joins. Add agents to decide it yourself.</p>
                )}
                <div className="flex items-center gap-3">
                    <Button ref={adding} type="button" variant="secondary" leadingIcon={Plus} disabled={full} onClick={add}>
                        Add agent
                    </Button>
                    {full && <span className={caption}>A team has at most {MAX_SPECIALISTS} agents beside the lead.</span>}
                </div>
            </div>
            {save.isError && (
                <div className="shrink-0 px-6 pt-2">
                    <Banner status="error" size="compact" role="alert">
                        <BannerTitle>{save.error.message}</BannerTitle>
                    </Banner>
                </div>
            )}
            <DialogFooter inert={locked} className="mt-0 shrink-0 px-6 pt-4 pb-6">
                {agents.length > 0 && (
                    <Button
                        type="button"
                        variant="ghost"
                        className="mr-auto"
                        onClick={() => {

                            change(() => []);
                            focusAdding();
                        }}
                    >
                        Let the lead choose
                    </Button>
                )}
                <Button ref={saving} type="submit" loading={save.isPending}>
                    Save
                </Button>
            </DialogFooter>
        </form>
    );
}

/** Shows the team that is here at once, and lets it be changed when it is the one on the server now. */
function TeamContent({ save, onClose }: Pick<TeamFormProps, 'save' | 'onClose'>) {

    const team = useTeamToEdit();

    if (team.data && (team.isCurrent || team.isFetching)) return <TeamForm saved={team.data} waiting={!team.isCurrent} save={save} onClose={onClose} />;

    return (
        <>
            <TeamHeader />
            <div className="px-6 pb-6">
                {team.isError ? (
                    <Banner status="error" size="compact" role="alert">
                        <BannerTitle>Could not load your team</BannerTitle>
                        <BannerDescription>Check your connection and try again.</BannerDescription>
                        <BannerActions>
                            <BannerAction onClick={() => void team.refetch()}>Try again</BannerAction>
                        </BannerActions>
                    </Banner>
                ) : (
                    <Skeleton aria-label="Loading your team" className="h-14 rounded-xl" />
                )}
            </div>
        </>
    );
}

/** Opens the settings of the team. Hidden with the Team switch, when the provider cannot lead a team. */
export function TeamSetupButton({ disabled, onOpen }: { disabled: boolean; onOpen: () => void }) {

    const { teams } = useAgentModels();

    if (!teams) return null;

    return (
        <Tool label="Set up the team" size="icon-compact" className="shrink-0" disabled={disabled} aria-haspopup="dialog" onClick={onOpen}>
            <UserCog />
        </Tool>
    );
}

/** Belongs outside the message bar, which would otherwise take the keys and clicks in here for its own. */
export function TeamSetupDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {

    const save = useSaveTeam();

    function close() {

        save.reset();
        onOpenChange(false);
    }

    return (
        <Dialog open={open} onOpenChange={(next) => !next && !save.isPending && close()}>
            {/* At a fixed distance from the top, so the title stays while agents come and go. */}
            <DialogContent size="lg" position="top" className="flex max-h-[calc(88dvh-1rem)] flex-col overflow-hidden p-0">
                <TeamContent save={save} onClose={close} />
            </DialogContent>
        </Dialog>
    );
}
