import type { IconName } from '@/shared/lib/icon-context';

// Command line tools and old replies give only the name of a tool; the tools of this app describe each step themselves.
const toolCopy: Record<string, { label: string; icon: IconName }> = {
    read_file: { label: 'Read a file', icon: 'file' },
    Read: { label: 'Read a file', icon: 'file' },
    write: { label: 'Write a file', icon: 'pencil' },
    Write: { label: 'Write a file', icon: 'pencil' },
    search_replace: { label: 'Edit a file', icon: 'pencil' },
    Edit: { label: 'Edit a file', icon: 'pencil' },
    Bash: { label: 'Run a command', icon: 'play' },
    Grep: { label: 'Search the workspace', icon: 'search' },
    Search: { label: 'Search the workspace', icon: 'search' },
    check_design: { label: 'Check the model', icon: 'search' },
    run_simulation: { label: 'Run the simulation', icon: 'play' },
    set_environment: { label: 'Build the test environment', icon: 'globe' },
    stress_test: { label: 'Stress test a part', icon: 'search' },
    view_design: { label: 'Look at the model', icon: 'file' },
    show_parts: { label: 'Show parts', icon: 'dot' },
};

export function describeTool(name: string) {

    return toolCopy[name] ?? { label: name.replace(/[_-]+/g, ' '), icon: 'dot' as const };
}
