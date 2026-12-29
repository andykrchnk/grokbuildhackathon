import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';

const Theme = createContext({ dark: true, toggle: () => {} });

export const useTheme = () => useContext(Theme);
export function ThemeProvider({ children }: { children: ReactNode }) {

    const [dark, setDark] = useState(() => {

        if (typeof window === 'undefined') return true;

        try {

            return localStorage.getItem('theme') !== 'light';
        } catch {

            return true;
        }
    });

    function toggle() {

        setDark((value) => !value);
    }

    useEffect(() => {

        function shortcut(event: KeyboardEvent) {

            const target = event.target;

            if (event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.key.toLowerCase() !== 't') return;

            if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input,textarea,select,[role="textbox"]'))) return;
            toggle();
        }

        window.addEventListener('keydown', shortcut);

        return () => window.removeEventListener('keydown', shortcut);
    }, []);
    useEffect(() => {

        document.documentElement.classList.toggle('dark', dark);
        // The bar of a phone's browser takes the color of the stage.
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0b0c0e' : '#eceef1');

        try {

            localStorage.setItem('theme', dark ? 'dark' : 'light');
        } catch {

            console.warn('Theme preference could not be saved');
        }
    }, [dark]);

    return <Theme.Provider value={{ dark, toggle }}>{children}</Theme.Provider>;
}
