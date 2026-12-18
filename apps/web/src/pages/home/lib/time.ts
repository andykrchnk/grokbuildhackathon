import { useEffect, useState } from 'react';

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

const sameYear = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' });

const otherYear = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' });

const full = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });

const MINUTE = 60_000,
    HOUR = 60 * MINUTE,
    DAY = 24 * HOUR;

/** "Just now", "12 minutes ago", "yesterday", "5 days ago", then a date. */
export function formatEdited(iso: string, now: number): string {

    const then = Date.parse(iso);

    if (Number.isNaN(then)) return 'Unknown';

    const ago = Math.max(0, now - then);

    if (ago < MINUTE) return 'Just now';

    if (ago < HOUR) return relative.format(-Math.floor(ago / MINUTE), 'minute');

    if (ago < DAY) return relative.format(-Math.floor(ago / HOUR), 'hour');

    if (ago < 7 * DAY) {

        const days = Math.floor(ago / DAY);

        const label = relative.format(-days, 'day');

        return label.charAt(0).toUpperCase() + label.slice(1);
    }

    const date = new Date(then);

    return (date.getFullYear() === new Date(now).getFullYear() ? sameYear : otherYear).format(date);
}

/** The exact time, for a tooltip or `title`. */
export function formatExact(iso: string): string {

    const then = Date.parse(iso);

    return Number.isNaN(then) ? '' : full.format(then);
}

/** The current time, refreshed each minute so relative labels stay true. */
export function useNow(): number {

    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {

        const timer = window.setInterval(() => setNow(Date.now()), MINUTE);

        return () => window.clearInterval(timer);
    }, []);

    return now;
}
