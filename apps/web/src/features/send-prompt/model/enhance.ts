import { useMutation } from '@tanstack/react-query';

import { enhancePrompt } from '../api/agent.ts';

/** Rewrites the composer draft into a clearer prompt for this design that the user can still edit. */
export function useEnhancePrompt(designId: string | undefined) {

    return useMutation({ mutationFn: (draft: string) => enhancePrompt({ text: draft, designId }) });
}
