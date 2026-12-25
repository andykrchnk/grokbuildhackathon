import { CliIdZod, type AgentProblem, type AgentProblemCode, type CliId, type ConnectionStatus, type OtherConnection, type ProviderId, type ProviderOption } from '@repo/types';

/** What a button next to a problem does. `edit` opens the settings of the provider in use, `choose` all providers, and `accept` goes on with the one the server brings. */
export type ProblemActionKind = 'sign-in' | 'check' | 'edit' | 'choose' | 'accept';

export interface ProblemAction {
    kind: ProblemActionKind;
    label: string;
}

const signIn: ProblemAction = { kind: 'sign-in', label: 'Sign in' };

const check: ProblemAction = { kind: 'check', label: 'Check again' };

const choose: ProblemAction = { kind: 'choose', label: 'Choose another provider' };

/** Codes that a different key can solve. */
const aboutKey: ReadonlySet<AgentProblemCode> = new Set(['key_missing', 'key_refused', 'not_allowed']);

/** Codes that a different model of the same provider can solve. */
const aboutModel: ReadonlySet<AgentProblemCode> = new Set(['model_unavailable', 'tools_unsupported', 'context_too_long']);

/** What the page behind `docsUrl` is: for a key or credit it is the provider's own page, else instructions. */
export function docsLabel(code: AgentProblemCode) {

    return aboutKey.has(code) || code === 'no_credit' ? 'Open API keys' : 'Guide';
}

type Current = Pick<ConnectionStatus, 'provider' | 'source' | 'options'>;

export function optionOf(options: readonly ProviderOption[], id: ProviderId | undefined) {

    return options.find((option) => option.id === id);
}

/** The user's own connection to a provider, in use or beside it. What the server brings is not theirs. */
export function connectionOf(status: Pick<ConnectionStatus, 'provider' | 'source' | 'model' | 'baseUrl' | 'keyEnding' | 'ready' | 'problem' | 'others'>, id: ProviderId) {

    return status.source === 'own' && status.provider === id ? status : otherFor(status, id);
}

/** What the user connected beside the provider in use. The first of them takes its place when that one is removed. */
export function ownOthers({ others }: Pick<ConnectionStatus, 'others'>) {

    return others.filter(({ source }) => source === 'own');
}

/** What the server brings, while something of the user is in use. */
export function serverOther({ others }: Pick<ConnectionStatus, 'others'>) {

    return others.find(({ source }) => source === 'server');
}

/** One connection beside the provider in use: the user's own, and for a team also the one that the server brings. */
export function otherFor({ others }: Pick<ConnectionStatus, 'others'>, id: ProviderId, { team = false } = {}) {

    return others.find(({ provider, source }) => provider === id && (team || source === 'own'));
}

/** Whether the user sets it up in a form here, with a key or an address. */
export function hasForm(option: ProviderOption | undefined) {

    return option?.needs === 'key' || option?.needs === 'address';
}

/** The tool a sign-in from here belongs to: the one whose sign-in just failed, else the one in use, else the first the app can sign in to. */
export function signInTool({ provider, options }: Pick<Current, 'provider' | 'options'>): CliId | undefined {

    const able = options.filter((option) => option.canSignIn);

    const failed = able.find((option) => option.problem?.code === 'sign_in_failed');

    return CliIdZod.safeParse((failed ?? optionOf(able, provider) ?? able[0])?.id).data;
}

/** What helps with a problem of the connection, the most useful first. */
export function actionsFor({ code }: AgentProblem, current: Current): ProblemAction[] {

    const option = optionOf(current.options, current.provider);

    // Whoever runs the server set up its provider, so a user can only bring their own.
    const editable = current.source === 'own' && hasForm(option);

    // Without the second one the notice would stay for whoever is happy with what the server brings.
    if (code === 'not_connected')
        return [{ kind: 'choose', label: 'Choose a provider' }, ...(current.source === 'server' ? [{ kind: 'accept' as const, label: 'Use the provider of this server' }] : [])];

    // A tool the app cannot sign in to says how in its steps; the user comes back when it is done.
    if (code === 'not_signed_in') return option?.canSignIn ? [signIn, choose] : [check, choose];

    if (code === 'sign_in_failed') return signInTool(current) ? [{ kind: 'sign-in', label: 'Try again' }, choose] : [check, choose];

    if (aboutKey.has(code)) return editable ? [{ kind: 'edit', label: 'Change the key' }, choose] : [choose, check];

    if (aboutModel.has(code)) return editable ? [{ kind: 'edit', label: 'Choose another model' }, choose] : [choose];

    if (code === 'unreachable' && option?.needs === 'address' && editable) return [check, { kind: 'edit', label: 'Change the address' }, choose];

    return [check, choose];
}

/** What the empty composer says while no run can start. */
export function placeholderFor({ code }: AgentProblem, { provider, options }: Pick<Current, 'provider' | 'options'>) {

    const option = optionOf(options, provider);

    const name = option?.name ?? 'the AI provider';

    // A tool that this server no longer offers leaves nothing behind to fix.
    if (code === 'not_connected' || (code === 'not_allowed' && !option)) return 'Choose an AI provider to start…';

    if (code === 'cli_missing') return 'Install ' + name + ' to start…';

    if (code === 'cli_outdated') return 'Update ' + name + ' to start…';

    if (code === 'not_signed_in' || code === 'sign_in_failed') return 'Sign in to ' + name + ' to start…';

    // A tool has no key. Its account may not be allowed to use it.
    if (aboutKey.has(code) && option?.needs !== 'sign-in') return 'Fix the API key to start…';

    return 'Fix the AI provider to start…';
}

/** What is in the way of a run, also when the server names no reason. */
export function problemOf({ ready, problem }: Pick<ConnectionStatus, 'ready' | 'problem'>): AgentProblem | undefined {

    if (problem || ready) return problem;

    return { code: 'not_connected', title: 'No AI provider yet', detail: 'Choose which AI works on your designs.', steps: [] };
}

/** Whether a run failed because of this problem. The server ends such a reason with what it saved. */
export function causedRun({ detail }: AgentProblem, reason: string | undefined) {

    return detail !== '' && reason !== undefined && reason.includes(detail);
}

/** Whether someone can talk to the team. A command line tool and the demo only work on designs; they answer no questions. */
export function canTalk(provider: ProviderId | undefined) {

    return provider !== undefined && provider !== 'demo' && !CliIdZod.safeParse(provider).success;
}

/** The recommended tool, which stands above all others with its state and its button. */
export function leadTool(options: readonly ProviderOption[]) {

    return options.find((option) => option.needs === 'sign-in' && option.recommended);
}

/**
 * Where the recommended tool stands: in a panel with all it needs until it is connected and well, then as a row like
 * the others. In use it is `above` the list already.
 */
export function placeOfLead(status: ConnectionStatus, lead: ProviderOption, { team = false } = {}): 'panel' | 'row' | 'above' {

    if (status.source === 'own' && status.provider === lead.id && toolState(status, lead).state === 'ready') return 'above';

    return otherFor(status, lead.id, { team })?.ready ? 'row' : 'panel';
}

/** Whether the overview has to tell a problem: not when the recommended tool shows it already, and an empty choice is no problem there. */
export function tellsProblem(status: ConnectionStatus) {

    const problem = problemOf(status);

    if (!problem || problem.code === 'not_connected') return false;

    const lead = leadTool(status.options);

    return !lead || status.provider !== lead.id || toolState(status, lead).state === 'ready';
}

export type ToolState = 'ready' | 'waiting' | 'sign-in' | 'failed' | 'checking' | 'set-up';

/** Where a command line tool stands, and what is in its way. */
export function toolState(
    { signIn: open, problem: current, ...status }: Pick<ConnectionStatus, 'signIn' | 'problem' | 'provider' | 'options'>,
    option: ProviderOption,
): { state: ToolState; problem?: AgentProblem } {

    if (open?.provider === option.id) return { state: 'waiting' };

    // The status may tell of a failed sign-in while another provider, or none, is in use. It does not name the tool.
    const failed = [option.problem, option.canSignIn && signInTool(status) === option.id ? current : undefined].find((problem) => problem?.code === 'sign_in_failed');

    if (failed) return { state: 'failed', problem: failed };

    const { problem } = option;

    if (option.pending) return { state: 'checking', problem };

    if (problem?.code === 'not_signed_in') return { state: 'sign-in', problem };

    // Available only means that it is installed. One that gave no answer may not work.
    return { state: option.available && !problem ? 'ready' : 'set-up', problem };
}

/** Whether the design agent works with this tool now. The ready of the status only tells that the files of a sign-in are there, so a new sign-in that waits or failed counts more. */
export function isInUse(status: Pick<ConnectionStatus, 'provider' | 'source' | 'ready' | 'signIn' | 'problem' | 'options'>, option: ProviderOption) {

    const { state } = toolState(status, option);

    return status.provider === option.id && status.source === 'own' && status.ready && state !== 'waiting' && state !== 'failed';
}

/** Why the code of a sign-in did not work, from the status that came back for it. Undefined when the user is signed in now. */
export function codeProblem({ signIn: open, problem, options }: Pick<ConnectionStatus, 'signIn' | 'problem' | 'options'>, tool: CliId): string | undefined {

    if (open?.provider === tool) return 'There is no answer yet. Wait a moment, or cancel and start again.';

    const own = optionOf(options, tool)?.problem;

    // Nothing else is asked for at this moment, so a failed sign-in is this one, also where the option does not say it.
    const failed = [own, problem].find((one) => one?.code === 'sign_in_failed');

    if (failed) return failed.title + '. ' + failed.detail;

    return own && 'This sign-in has ended. Start it again.';
}

/** Codes of a tool that is there but did not say how it stands. */
const silent: ReadonlySet<AgentProblemCode | undefined> = new Set(['timed_out', 'unreachable', 'provider_failed', 'rate_limited']);

export interface StateBadge {
    label: string;
    color: 'green' | 'amber' | 'red' | 'gray' | 'accent';
}

/** The state of a tool in a word or two, and its color. */
export function toolBadge({ state, problem }: ReturnType<typeof toolState>): StateBadge {

    if (state === 'ready') return { label: 'Ready', color: 'green' };

    if (state === 'waiting') return { label: 'Signing in', color: 'accent' };

    if (state === 'sign-in') return { label: 'Signed out', color: 'amber' };

    if (state === 'failed') return { label: 'Sign-in failed', color: 'red' };

    if (state === 'checking') return { label: 'Checking', color: 'gray' };

    if (silent.has(problem?.code)) return { label: 'Not answering', color: 'amber' };

    if (problem?.code === 'cli_missing') return { label: 'Not installed', color: 'gray' };

    if (problem?.code === 'not_allowed') return { label: 'Not available', color: 'gray' };

    return problem?.code === 'cli_outdated' ? { label: 'Update needed', color: 'amber' } : { label: 'Not working', color: 'red' };
}

const NEEDS_ATTENTION: StateBadge = { label: 'Needs attention', color: 'amber' };

/** The state of the provider in use. */
export function currentBadge({ ready }: Pick<ConnectionStatus, 'ready'>): StateBadge {

    return ready ? { label: 'In use', color: 'green' } : NEEDS_ATTENTION;
}

/** The state of a provider that is connected beside the one in use. */
export function otherBadge({ ready }: Pick<OtherConnection, 'ready'>): StateBadge {

    return ready ? { label: 'Connected', color: 'green' } : NEEDS_ATTENTION;
}

/** What stands next to a provider in the list. For a team, what the server brings is connected too. */
export function providerBadge(status: ConnectionStatus, option: ProviderOption, { team = false } = {}): StateBadge | undefined {

    if (status.provider === option.id && status.source === 'own') return currentBadge(status);

    const other = otherFor(status, option.id, { team });

    const tool = option.needs === 'sign-in' ? toolState(status, option) : undefined;

    // What a tool is missing says more than that something is.
    if (other && (other.ready || !tool || tool.state === 'ready')) return otherBadge(other);

    if (tool) return toolBadge(tool);

    return option.recommended ? { label: 'Recommended', color: 'gray' } : undefined;
}
