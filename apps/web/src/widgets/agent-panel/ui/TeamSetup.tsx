import { useId, useRef, useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import { Plus, UserCog, X } from 'lucide-react';

import { AGENT_NOTE_MAX, LEAD, MAX_SPECIALISTS, type AgentModel, type SpecialistRole, type TeamAgent } from '@repo/types';
import { roleIcon } from '@/entities/team';
import { ModelSearch, SEARCH_FROM, wholeName } from '@/features/connect-provider';
import { chooseTeam, checkAgents, hasRoom, saveAgents, suggestAgent, useAgentModels, currentAgents, withRole, type AgentProblems } from '@/features/send-prompt';
import { Tool } from '@/shared/components/tool';
import { typeClass } from '@/shared/lib/size-context';
import { spring } from '@/shared/lib/springs';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/shared/ui/dialog';
import { Field, FieldError } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/shared/ui/select';
import { Textarea } from '@/shared/ui/textarea';

// Who builds with the lead. Without anybody here the lead chooses for itself.

const duties: Record<SpecialistRole, string> = {
    modeler: 'Builds parts',
    mechanism: 'Builds what moves',
    tester: 'Tests the design',
    reviewer: 'Reviews the design',
};

const roles = Object.keys(duties) as SpecialistRole[];

/** Stands for the model of the lead in the list. No model has this ID, because IDs start with a letter or a digit. */
const AS_LEAD = '*';

const caption = cn('text-muted-foreground', typeClass('caption'));

/** One row of the form. The key stays while the name is typed. */
type Draft = TeamAgent & { key: string };

const draftOf = (agent: TeamAgent): Draft => ({ ...agent, key: crypto.randomUUID() });

function AgentModelSelect({ agent, models, onChange }: { agent: TeamAgent; models: readonly AgentModel[]; onChange: (model: string | undefined) => void }) {

    const id = useId();

    const options = [
        { id: AS_LEAD, label: 'Same model as the lead', detail: '' },
        ...models.map((model) => ({ ...model, label: model.label + (model.highUsage ? ' (high usage)' : '') })),
    ];

    const choose = (model: string) => onChange(model === AS_LEAD ? undefined : model);

    const value = agent.model ?? AS_LEAD;

    if (models.length > SEARCH_FROM * 2)
        return (
            <div>
                <label htmlFor={id} className="sr-only">
                    AI model of {agent.name}
                </label>
                <ModelSearch id={id} models={options} value={value} onChange={choose} />
            </div>
        );

    return (
        <Select value={value} onValueChange={choose}>
            <SelectTrigger aria-label={'AI model of ' + agent.name} className="w-full min-w-0" />
            <SelectContent>
                {options.map((option, index) => (
                    <SelectItem key={option.id} index={index} value={option.id} className={cn(wholeName, 'min-h-9')}>
                        {option.label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

interface AgentCardProps {
    agent: Draft;
    /** Its place in the list, from 1. */
    place: number;
    others: readonly TeamAgent[];
    models: readonly AgentModel[];
    problem?: AgentProblems;
    /** Just added, so its name can be typed at once. */
    fresh: boolean;
    onChange: (agent: Draft) => void;
    onRemove: () => void;
}

function AgentCard({ agent, place, others, models, problem, fresh, onChange, onRemove }: AgentCardProps) {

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
            <div className={cn('grid gap-2', models.length > 1 && 'sm:grid-cols-2')}>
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
                {models.length > 1 && <AgentModelSelect agent={{ ...agent, name: called }} models={models} onChange={(model) => onChange({ ...agent, model })} />}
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

function TeamForm({ onClose }: { onClose: () => void }) {

    const { models, selected } = useAgentModels();

    const [agents, setAgents] = useState(() => currentAgents().map(draftOf));

    const [fresh, setFresh] = useState<string>();

    /** Problems show from the first try to save on, not while the first name is typed. */
    const [tried, setTried] = useState(false);

    const form = useRef<HTMLFormElement>(null);

    const adding = useRef<HTMLButtonElement>(null);

    const check = checkAgents(agents);

    const problems = tried && !check.ok ? check.problems : [];

    const LeadIcon = roleIcon('lead');

    const full = !hasRoom(agents);

    // The button that was pressed is gone, and in a full team this one can only take the focus after the change.
    const focusAdding = () => requestAnimationFrame(() => adding.current?.focus());

    function add() {

        const agent = draftOf(suggestAgent(agents));

        setAgents([...agents, agent]);
        setFresh(agent.key);
    }

    function submit(event: FormEvent) {

        event.preventDefault();

        if (!check.ok) {

            setTried(true);
            requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());

            return;
        }

        saveAgents(check.agents);

        // Whoever puts a team together wants to see it work.
        if (check.agents.length) chooseTeam(true);
        onClose();
    }

    return (
        <form ref={form} noValidate onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
            <DialogHeader className="mb-0 shrink-0 px-6 pt-6 pr-14 pb-4">
                <DialogTitle>Your team</DialogTitle>
                <DialogDescription className="text-pretty">
                    Who builds with the lead while Team is on, in all your projects. Up to three agents work at the same time. The team is kept in this browser.
                </DialogDescription>
            </DialogHeader>
            <div className="scroll-fade flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 pt-1 pb-2">
                <div className="flex items-center gap-2 rounded-xl bg-hover p-3">
                    <LeadIcon aria-hidden size={16} strokeWidth={1.75} className="mx-1 shrink-0 text-muted-foreground" />
                    <div className="flex min-w-0 flex-1 flex-col">
                        <span className={typeClass('body')}>{LEAD}</span>
                        <span className={caption}>Plans the design, hands out the work and answers you</span>
                    </div>
                    {selected && <span className={cn('max-w-2/5 shrink-0 truncate', caption)}>{selected.label}</span>}
                </div>
                {agents.length > 0 ? (
                    <ul aria-label="Agents" className="flex flex-col gap-3">
                        {agents.map((agent, index) => (
                            <AgentCard
                                key={agent.key}
                                agent={agent}
                                place={index + 1}
                                others={agents.filter((other) => other !== agent)}
                                models={models}
                                problem={problems[index]}
                                fresh={agent.key === fresh}
                                onChange={(next) => setAgents(agents.map((other) => (other === agent ? next : other)))}
                                onRemove={() => {

                                    setAgents(agents.filter((other) => other !== agent));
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
            <DialogFooter className="mt-0 shrink-0 px-6 pt-4 pb-6">
                {agents.length > 0 && (
                    <Button
                        type="button"
                        variant="ghost"
                        className="mr-auto"
                        onClick={() => {

                            setAgents([]);
                            focusAdding();
                        }}
                    >
                        Let the lead choose
                    </Button>
                )}
                <Button type="submit">Save</Button>
            </DialogFooter>
        </form>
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

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {/* At a fixed distance from the top, so the title stays while agents come and go. */}
            <DialogContent size="lg" position="top" className="flex max-h-[calc(88dvh-1rem)] flex-col overflow-hidden p-0">
                <TeamForm onClose={() => onOpenChange(false)} />
            </DialogContent>
        </Dialog>
    );
}
