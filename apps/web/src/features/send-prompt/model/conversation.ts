import { create } from 'zustand';

type Message = { role: 'user' | 'agent'; text: string };
export const useConversation = create(() => ({ messages: [] as Message[], busy: false }));
export function sendPrompt(value: string) {

    const text = value.trim();

    if (!text || useConversation.getState().busy) return;
    useConversation.setState(({ messages }) => ({ messages: [...messages, { role: 'user', text }], busy: true }));
    setTimeout(
        () =>
            useConversation.setState(({ messages }) => ({
                busy: false,
                messages: [...messages, { role: 'agent', text: 'This is a local preview. To explore the design, switch iterations below the viewport or play the gear train.' }],
            })),
        900,
    );
}
