import { access, constants } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { $$grok } from '@repo/agent';

export type AgentAuthMode = 'oauth' | 'apiKey' | 'disabled';

export type AgentAuthBlockerCode = 'provider_disabled' | 'cli_missing' | 'not_signed_in';

export type AgentAuthBlocker = {
    code: AgentAuthBlockerCode;
    title: string;
    detail: string;
    steps: string[];
    docsUrl?: string;
};

export type AgentAuthStatus = {
    mode: AgentAuthMode;
    signedIn: boolean;
    providerEnabled: boolean;
    cliInstalled: boolean;
    ready: boolean;
    blocker?: AgentAuthBlocker;
};

export type AgentAuth = {
    status: () => Promise<AgentAuthStatus>;
    login?: () => Promise<{ url: string }>;
};

type LoginHandle = {
    url: string;
    done: Promise<boolean>;
    cancel: () => void;
};

const INSTALL_DOCS = 'https://docs.grok.com/build/cli/headless-scripting';

function disabledBlocker(): AgentAuthBlocker {

    return {
        code: 'provider_disabled',
        title: 'Design agent is disabled',
        detail: 'The server started without a Grok provider, so chat cannot run.',
        steps: [
            'Install the Grok Build CLI if needed: ' + INSTALL_DOCS,
            'export GROK_LOGIN_HOME="$HOME/.local/share/grokbuildhackathon"',
            'export GROK_BIN="$GROK_LOGIN_HOME/.local/bin/grok"',
            'export AGENT_PROVIDER=grok EXPERIMENTS_ROOT="$PWD/experiments"',
            'Restart with: TURBO_UI=stream pnpm dev',
        ],
        docsUrl: INSTALL_DOCS,
    };
}

function missingCliBlocker(executable?: string): AgentAuthBlocker {

    const pathHint = executable?.trim() || '$GROK_LOGIN_HOME/.local/bin/grok';

    return {
        code: 'cli_missing',
        title: 'Grok Build CLI is not installed',
        detail: 'Chat needs the local headless `grok` binary. Nothing is available at ' + pathHint + '.',
        steps: [
            'Install Grok Build CLI from ' + INSTALL_DOCS,
            'export GROK_LOGIN_HOME="$HOME/.local/share/grokbuildhackathon"',
            'export GROK_BIN="$GROK_LOGIN_HOME/.local/bin/grok"',
            'Confirm the binary exists: ls -la "$GROK_BIN"',
            'Restart the server with AGENT_PROVIDER=grok, then authorize in this panel',
        ],
        docsUrl: INSTALL_DOCS,
    };
}

function notSignedInBlocker(): AgentAuthBlocker {

    return {
        code: 'not_signed_in',
        title: 'Connect Grok Build',
        detail: 'Sign in to the local headless Grok CLI once. The browser opens Cursor OAuth, then chat can run.',
        steps: ['Click Authorize Grok CLI', 'Finish sign-in in the browser', 'Return here — status refreshes automatically'],
        docsUrl: INSTALL_DOCS,
    };
}

function claudeBlocker(): AgentAuthBlocker {

    return {
        code: 'provider_disabled',
        title: 'Design agent is not configured',
        detail: 'The server runs Claude but has no ANTHROPIC_API_KEY, so chat cannot run.',
        steps: ['Set ANTHROPIC_API_KEY in the server environment', 'Restart the server'],
    };
}

async function isExecutable(path: string | undefined) {

    if (!path || !isAbsolute(path)) return false;

    try {

        await access(path, constants.X_OK);

        return true;
    } catch {

        return false;
    }
}

export function createAgentAuth(env: Readonly<Record<string, string | undefined>>): AgentAuth {

    switch (env.AGENT_PROVIDER) {
        case undefined:
        case 'disabled':
            return {
                async status() {

                    return {
                        mode: 'disabled',
                        signedIn: false,
                        providerEnabled: false,
                        cliInstalled: false,
                        ready: false,
                        blocker: disabledBlocker(),
                    };
                },
            };
        case 'grok': {

            const executable = env.GROK_BIN;

            if (env.GROK_LOGIN_HOME !== undefined) {

                const loginHome = env.GROK_LOGIN_HOME;

                let pending: LoginHandle | undefined;

                return {
                    async status() {

                        const cliInstalled = await isExecutable(executable);

                        if (!cliInstalled) {

                            return {
                                mode: 'oauth',
                                signedIn: false,
                                providerEnabled: true,
                                cliInstalled: false,
                                ready: false,
                                blocker: missingCliBlocker(executable),
                            };
                        }

                        const { signedIn } = await $$grok.status({ loginHome });

                        if (!signedIn) {

                            return {
                                mode: 'oauth',
                                signedIn: false,
                                providerEnabled: true,
                                cliInstalled: true,
                                ready: false,
                                blocker: notSignedInBlocker(),
                            };
                        }

                        return {
                            mode: 'oauth',
                            signedIn: true,
                            providerEnabled: true,
                            cliInstalled: true,
                            ready: true,
                        };
                    },
                    async login() {

                        if (!(await isExecutable(executable))) throw new Error('Grok Build CLI is not installed at GROK_BIN. Install it, then restart the server.');

                        if (!executable) throw new Error('Grok requires GROK_BIN');

                        const { signedIn } = await $$grok.status({ loginHome });

                        if (signedIn) throw new Error('Grok CLI is already signed in');

                        if (pending) return { url: pending.url };

                        const session = await $$grok.login({ executable, loginHome });

                        pending = session;

                        void session.done.finally(() => {

                            if (pending === session) pending = undefined;
                        });

                        return { url: session.url };
                    },
                };
            }

            const apiKey = env.XAI_API_KEY?.trim();

            if (!apiKey) {

                return {
                    async status() {

                        return {
                            mode: 'disabled',
                            signedIn: false,
                            providerEnabled: false,
                            cliInstalled: await isExecutable(executable),
                            ready: false,
                            blocker: disabledBlocker(),
                        };
                    },
                };
            }

            return {
                async status() {

                    const cliInstalled = await isExecutable(executable);

                    if (!cliInstalled) {

                        return {
                            mode: 'apiKey',
                            signedIn: false,
                            providerEnabled: true,
                            cliInstalled: false,
                            ready: false,
                            blocker: missingCliBlocker(executable),
                        };
                    }

                    return {
                        mode: 'apiKey',
                        signedIn: true,
                        providerEnabled: true,
                        cliInstalled: true,
                        ready: true,
                    };
                },
            };
        }

        case 'claude': {

            const ready = Boolean(env.ANTHROPIC_API_KEY?.trim());

            return {
                async status() {

                    return ready
                        ? { mode: 'apiKey', signedIn: true, providerEnabled: true, cliInstalled: true, ready: true }
                        : { mode: 'disabled', signedIn: false, providerEnabled: false, cliInstalled: true, ready: false, blocker: claudeBlocker() };
                },
            };
        }

        default:
            throw new Error('Unsupported AGENT_PROVIDER');
    }
}
