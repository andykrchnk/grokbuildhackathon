import { useAssembly } from '@/entities/assembly';

export function SimulationTimeline() {

    const model = useAssembly((state) => state.model);

    if (model)
        return (
            <section aria-label="CAD preview" className="shrink-0 flex items-center justify-between border-t h-12 px-4 text-caption text-muted-foreground">
                <span>CAD preview</span>
                <span>Static model</span>
            </section>
        );

    return null;
}
