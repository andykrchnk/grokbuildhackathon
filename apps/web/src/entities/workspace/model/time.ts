/** "Just now", "12 min ago", "3 h ago", "Yesterday", then a short date. */
export function formatRelative(time: number | string, reference = Date.now()) {

    const stamp = typeof time === 'string' ? Date.parse(time) : time;

    const minutes = Math.round((reference - stamp) / 60000);

    if (minutes < 1) return 'Just now';

    if (minutes < 60) return minutes + ' min ago';

    const hours = Math.round(minutes / 60);

    if (hours < 24) return hours + ' h ago';

    if (hours < 48) return 'Yesterday';

    return new Date(stamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
