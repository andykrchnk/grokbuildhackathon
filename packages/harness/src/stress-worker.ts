import { $$stress, type StressProblem } from '@repo/physics';

import { answer } from './worker.ts';

// Runs as a process of its own: a problem comes in, the figures and the picture go out.
await answer<StressProblem>((problem) => $$stress.test(problem));
