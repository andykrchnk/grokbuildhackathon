import { useEffect } from 'react';
import { useMutation } from '@tanstack/react-query';

import { downloadModel, type ExportFormat, type ExportTarget } from '../api/export.ts';

export type { ExportFormat };

/** The download choices, in menu order. */
export const exportFormats: readonly { format: ExportFormat; label: string }[] = [
    { format: 'stl', label: 'STL · 3D printing' },
    { format: 'step', label: 'STEP · CAD' },
];

// An export error stays readable for this long, then the control returns to normal.
const ERROR_MS = 5000;

/** Downloads a design; `pending` while the server builds the file, `error` briefly after a failure. */
export function useExportModel() {

    const { mutate, reset, isPending, error } = useMutation({
        mutationFn: ({ target, format }: { target: ExportTarget; format: ExportFormat }) => downloadModel(target, format),
    });

    useEffect(() => {

        if (!error) return;

        const timer = setTimeout(reset, ERROR_MS);

        return () => clearTimeout(timer);
    }, [error, reset]);

    return { exportModel: (target: ExportTarget, format: ExportFormat) => mutate({ target, format }), pending: isPending, error: error?.message ?? null };
}
