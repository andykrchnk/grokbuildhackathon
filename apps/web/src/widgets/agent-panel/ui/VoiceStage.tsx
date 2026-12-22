import { useEffect, useMemo, useRef } from 'react';
import { Keyboard, Mic, MicOff } from 'lucide-react';
import { motion, useReducedMotion, useTransform, type MotionValue } from 'motion/react';

import { useAssembly } from '@/entities/assembly';
import { identify, memberColor, memberShade, spotlight } from '@/entities/team';
import { useConversation } from '@/features/send-prompt';
import {
    chooseVoiceLanguage,
    endTalk,
    muteTalk,
    pressTalk,
    reportToUser,
    sentenceAt,
    useTalk,
    useVoiceLanguage,
    voiceLanguages,
    voiceLevel,
    type TalkPhase,
} from '@/features/voice';
import { SignalOrb, type OrbState } from '@/shared/components/signal-orb';
import { Tool } from '@/shared/components/tool';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/shared/ui/select';

// Talking to the team, in the place of the composer. One orb stands for the whole team: it
// glows with the user's voice, rolls while the answer is made and ripples with the words of
// the answer. While a part or an agent is named, the part lights up in the model and the orb
// takes the color of the agent whose work it is.

/** At most this often does the team speak up while it works. */
const REPORT_EVERY = 45_000;

/** The brand's own blues, for when no single agent is meant. */
const everyone = { color: '#2852f5', highlight: '#7ec9ff' };

const orbStates: Record<TalkPhase, OrbState> = { off: 'idle', starting: 'idle', listening: 'listening', thinking: 'thinking', speaking: 'speaking' };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The color of who is spoken about; undefined for the team as a whole. */
export function useSpokenColor() {

    const position = useSpokenAbout()?.position;

    return position ? memberColor(position) : undefined;
}

// A small change is often made by the lead alone; the parts still belong to who built them.
const latestTeam = (state: ReturnType<typeof useConversation.getState>) => state.turns.findLast((turn) => turn.team?.length)?.team;

/** Who and what is named at this moment of the answer: the parts to light up and the agent's place in the team. */
function useSpokenAbout() {

    const mention = useTalk(({ phase, mentions, at }) => (phase === 'speaking' ? mentions.findLast(({ start }) => start <= at) : undefined));

    const model = useAssembly((state) => state.model);

    const team = useConversation(latestTeam);

    return useMemo(() => {

        if (!mention) return undefined;

        const members = team ?? [];

        if (mention.kind === 'agent') {

            const member = members.find(({ name }) => same(name, mention.name));

            return { parts: member?.parts ?? [], position: member ? identify(members)(member.name).position : 0 };
        }

        const part = model?.parts.find(({ id, name }) => same(id, mention.name) || same(name, mention.name));

        const owner = part && members.find((member) => member.role !== 'lead' && member.parts.includes(part.id));

        return { parts: part ? [part.id] : [], position: owner ? identify(members)(owner.name).position : 0 };
    }, [mention, model, team]);
}

/** Lets the team tell what is new: now and then while it works, and always when it is done. */
function useReports() {

    const live = useConversation(({ phase }) => phase === 'submitted' || phase === 'streaming');

    const was = useRef(live);

    useEffect(() => {

        if (was.current && !live) reportToUser('finished');
        was.current = live;

        if (!live) return;

        const timer = setInterval(() => reportToUser('progress'), REPORT_EVERY);

        return () => clearInterval(timer);
    }, [live]);
}

function Caption({ empty }: { empty: boolean }) {

    const { phase, heard, say, at, muted, problem } = useTalk();

    const language = useVoiceLanguage((state) => state.language);

    if (problem) return <p role="alert">{problem}</p>;

    if (heard) return <p className="line-clamp-3">{heard.length > 170 ? '…' + heard.slice(-170) : heard}</p>;

    if (say && phase !== 'starting') {

        const { text, start } = sentenceAt(say, at, language);

        // The word being read counts as read.
        const read = phase === 'speaking' ? Math.min(text.length, Math.max(0, at - start) + (/^[\p{L}\p{N}]+/u.exec(say.slice(at))?.[0].length ?? 0)) : text.length;

        return (
            <p className="line-clamp-3">
                {text.slice(0, read)}
                <span className="text-muted-foreground">{text.slice(read)}</span>
            </p>
        );
    }

    if (phase === 'starting') return <p className="text-muted-foreground">Allow the microphone to start talking.</p>;

    if (muted) return <p className="text-muted-foreground">Your microphone is off.</p>;

    return <p className="text-muted-foreground">{empty ? 'Say what you want to build.' : 'Ask how it is going, or say what to change.'}</p>;
}

const words: Record<TalkPhase, string> = { off: '', starting: 'Connecting', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };

const actions: Partial<Record<TalkPhase, string>> = { thinking: 'Cancel this question', speaking: 'Interrupt' };

export function LanguagePicker() {

    const language = useVoiceLanguage((state) => state.language);

    return (
        <Select size="compact" value={language} onValueChange={(tag) => chooseVoiceLanguage(tag)}>
            <SelectTrigger variant="borderless" aria-label="Spoken language" className="w-fit min-w-0" />
            <SelectContent>
                {voiceLanguages.map(([tag, name], index) => (
                    <SelectItem key={tag} index={index} value={tag}>
                        {name}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}

export function VoiceStage({ waiting }: { waiting: number }) {

    const { phase, muted, heard } = useTalk();

    const empty = useAssembly((state) => !state.model?.parts.length);

    const about = useSpokenAbout();

    const orb = useRef<HTMLButtonElement>(null);

    useReports();

    useEffect(() => orb.current?.focus({ preventScroll: true }), []);

    const parts = about?.parts.join(' ');

    const position = about?.position ?? 0;

    useEffect(() => {

        if (!parts) return;
        spotlight({ panel: 'voice', name: '', position, parts: parts.split(' ') });

        return () => spotlight(null);
    }, [parts, position]);

    const { light, dark } = memberShade(position);

    const shade = position > 0 ? { color: light, highlight: dark } : everyone;

    const breathing = useTransform(voiceLevel, [0, 1], [1, useReducedMotion() ? 1 : 1.07]);

    return (
        <section aria-label="Voice conversation" className="flex flex-col items-center rounded-xl bg-surface-2/50 px-2 pt-4 pb-1.5">
            <button
                ref={orb}
                type="button"
                aria-label={muted ? 'Turn the microphone on' : (actions[phase] ?? (heard ? 'Send now' : 'Listening'))}
                onClick={pressTalk}
                className="size-30 rounded-full outline-none focus-visible:ring-1 focus-visible:ring-(--focus-ring) focus-visible:ring-offset-4 focus-visible:ring-offset-transparent cramped:size-18"
            >
                <motion.span className="block" style={{ scale: breathing }}>
                    <SignalOrb state={muted && phase === 'listening' ? 'idle' : orbStates[phase]} level={voiceLevel} {...shade} />
                </motion.span>
            </button>
            {/* Three lines, always: the orb and the model stay where they are while the words change. */}
            <div className={cn('mt-3 grid h-[66px] w-full max-w-[46ch] place-items-center px-2 text-center text-balance text-foreground', typeClass('subtitle'))}>
                <Caption empty={empty} />
            </div>
            <div className="grid w-full grid-cols-[1fr_auto_1fr] items-center gap-2">
                <div className="flex min-w-0">
                    <LanguagePicker />
                </div>
                <p className={cn('truncate text-muted-foreground', typeClass('caption'))}>
                    {muted ? 'Muted' : words[phase]}
                    {waiting > 0 && ` · ${waiting} waiting`}
                </p>
                <div className="flex justify-end gap-1">
                    <Tool
                        label={muted ? 'Turn microphone on' : 'Mute microphone'}
                        size="icon-compact"
                        aria-pressed={muted}
                        disabled={phase === 'starting'}
                        onClick={() => muteTalk(!muted)}
                    >
                        {muted ? <MicOff /> : <Mic />}
                    </Tool>
                    <Tool label="Back to typing" size="icon-compact" onClick={endTalk}>
                        <Keyboard />
                    </Tool>
                </div>
            </div>
        </section>
    );
}

// The middle bars reach higher, like a voice does.
const bars = [0.55, 1, 0.8, 0.5];

function Bar({ level, reach }: { level: MotionValue<number>; reach: number }) {

    const scaleY = useTransform(level, [0, 1], [0.22, reach]);

    return <motion.span className="h-3.5 w-0.5 rounded-full bg-(--fluid-accent)" style={{ scaleY }} />;
}

/** The dictation button's picture while it listens. */
export function VoiceBars() {

    return (
        <span aria-hidden className="flex size-4 items-center justify-center gap-0.5">
            {bars.map((reach, index) => (
                <Bar key={index} level={voiceLevel} reach={reach} />
            ))}
        </span>
    );
}
