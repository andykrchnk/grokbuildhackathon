import { useEffect, useState, type RefObject } from 'react';

/** True once the element has come within `margin` of the viewport; stays true. */
export function useSeen(ref: RefObject<Element | null>, margin = '240px') {

    const [seen, setSeen] = useState(false);

    useEffect(() => {

        const element = ref.current;

        if (seen || !element) return;

        if (typeof IntersectionObserver === 'undefined') {

            setSeen(true);

            return;
        }

        const observer = new IntersectionObserver(
            (entries) => {

                if (entries.some((entry) => entry.isIntersecting)) {

                    setSeen(true);
                    observer.disconnect();
                }
            },
            { rootMargin: margin },
        );

        observer.observe(element);

        return () => observer.disconnect();
    }, [ref, margin, seen]);

    return seen;
}
