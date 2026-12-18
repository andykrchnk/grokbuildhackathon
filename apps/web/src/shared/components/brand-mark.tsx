import { useId, type SVGProps } from 'react';

// TendonAI's mark (kept from Axial): a shaft section on its axis. A solid disc with the axis line
// running through it and past both edges, cut out where it crosses the disc.
export function BrandMark({ size = 22, label, ...props }: SVGProps<SVGSVGElement> & { size?: number; label?: string }) {

    const mask = useId();

    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} {...props}>
            <mask id={mask}>
                <rect width="24" height="24" fill="white" />
                <rect x="0" y="11.1" width="24" height="1.8" fill="black" />
                <circle cx="12" cy="12" r="2.4" fill="black" />
            </mask>
            <circle cx="12" cy="12" r="8" fill="currentColor" mask={`url(#${mask})`} />
            <rect x="0.5" y="11.1" width="2.6" height="1.8" rx="0.9" fill="currentColor" />
            <rect x="20.9" y="11.1" width="2.6" height="1.8" rx="0.9" fill="currentColor" />
        </svg>
    );
}
