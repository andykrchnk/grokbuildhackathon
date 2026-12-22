import { create } from 'zustand';

/** A message that another part of the page wants in the agent's composer. The person reads it there and sends it. */
export const useAsked = create<{ prompt: string | null }>(() => ({ prompt: null }));

export const askAgent = (prompt: string) => useAsked.setState({ prompt });
