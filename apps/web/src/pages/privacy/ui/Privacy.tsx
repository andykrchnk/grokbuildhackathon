import { Link } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';

import { DEMO_LIMITS } from '@repo/types';
import { env } from '@/shared/config/env';
import { canonical } from '@/shared/config/share';
import { typeClass } from '@/shared/lib/size-context';
import { cn } from '@/shared/lib/utils';
import { Button } from '@/shared/ui/button';

import type { ReactNode } from 'react';

const app = env.VITE_APP_NAME;

const ISSUES = 'https://github.com/andykrchnk/grokbuildhackathon/issues';

function Section({ title, children }: { title: string; children: ReactNode }) {

    return (
        <section className="flex flex-col gap-2">
            <h2 className={typeClass('subtitle')}>{title}</h2>
            {children}
        </section>
    );
}

/** What the app keeps about a person. Open to everybody, because they want to know before they sign in. */
export function Privacy() {

    return (
        <main className="min-h-dvh bg-background px-6 py-14 text-foreground sm:py-20">
            <link rel="canonical" href={canonical('/privacy')} />
            <div className="mx-auto flex max-w-prose flex-col gap-10">
                <div className="flex flex-col items-start gap-6">
                    {/* Loads the page anew, because the server decides whether the start is the app or the landing page. */}
                    <Button variant="ghost" className="-ml-3" leadingIcon={ArrowLeft} nativeButton={false} render={<Link to="/" reloadDocument />}>
                        Back to {app}
                    </Button>
                    <h1 className={typeClass('display')}>Privacy</h1>
                </div>
                <div className={cn('flex flex-col gap-8 text-pretty text-muted-foreground [&_h2]:text-foreground', typeClass('body'))}>
                    <Section title={`What ${app} keeps`}>
                        <p>
                            {app} is a demo, not a finished product. An account from Google or GitHub holds one project of up to {DEMO_LIMITS.megabytes}&nbsp;MB.
                        </p>
                        <p>
                            When you sign in with Google or GitHub, {app} keeps an ID that tells your account apart from others, and when you first and last signed in. It does not
                            ask for your email address and never sees your password.
                        </p>
                        <p>
                            It also keeps your projects, conversations and models, the agents in your team with your notes for them, and the AI connection you choose. API keys are
                            stored encrypted. If you use Grok Build, Claude Code or Codex, its sign-in is kept in a private folder on the server, which is not encrypted. It is
                            deleted when you remove the connection or delete your account, but not when you only switch to another AI. Grok Build also keeps a copy of each
                            conversation there, which is deleted as soon as it has finished its work. Everything else that Claude Code and Codex write there is deleted before and
                            after each run.
                        </p>
                        <p>
                            To stop attacks, the server remembers the internet address of sign-ins for up to an hour. Railway, which runs the server, also logs the internet
                            address, the browser and the page of each request, and keeps these logs for days or weeks.
                        </p>
                    </Section>
                    <Section title="Your name">
                        <p>Your name is kept only in the sign-in cookie of your browser, so the page can show who is signed in.</p>
                    </Section>
                    <Section title="Cookies">
                        <p>
                            One cookie keeps you signed in for up to seven days. Another lasts a few minutes while you sign in. Your browser also remembers settings, such as the
                            theme. There are no ads and no tracking.
                        </p>
                    </Section>
                    <Section title="Who else gets your data">
                        <p>The AI provider you choose gets your messages and designs, under its own terms. The server and the database run at Railway.</p>
                        <p>
                            If you dictate or talk with the agents, your browser turns speech into text and reads the answers aloud. Some browsers send the audio and the text to
                            their maker for that.
                        </p>
                    </Section>
                    <Section title="Deleting your data">
                        <p>
                            A project you delete disappears from your list at once. It is erased for good about a day later, and sooner when you start a new project or delete your
                            account.
                        </p>
                        <p>
                            To delete everything, open the account menu and choose Delete account. Your account, projects, conversations, models, team of agents and AI connection
                            are then erased for good. Backups of the database can hold a copy for some time after that.
                        </p>
                        <p>Projects of a team account belong to the team. They stay when a person leaves, and the person who runs the server can bring back a deleted one.</p>
                    </Section>
                    <Section title="Contact">
                        <p>
                            Questions? Ask them in the{' '}
                            <a
                                href={ISSUES}
                                target="_blank"
                                rel="noreferrer"
                                className="text-foreground underline underline-offset-4 transition-colors duration-80 hover:text-muted-foreground"
                            >
                                issues of {app} on GitHub
                            </a>
                            . Everybody can read them, so leave out anything private.
                        </p>
                    </Section>
                </div>
            </div>
        </main>
    );
}
