# TypeScript

Extend [the base config](../../tsconfig.base.json) in each workspace. Narrow unknown inputs once. Infer types from runtime schemas when available. Avoid `any` and casts that hide missing checks.

Represent mutually exclusive states with a discriminant, e.g. `{ type: 'ready', data: T } | { type: 'failed', error: Error }`. Handle every variant.
