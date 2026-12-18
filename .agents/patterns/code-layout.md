# Code layout

Group built-ins, external modules, internal aliases (`@/`, `@repo/`), relatives and type imports in that order. Let Prettier then ESLint fix spacing on touched files. Leave a blank line after a multiline block opens.

Name actions with verbs and booleans as predicates. Return early on invalid input. Keep one-use logic near its caller. Follow [ESLint](../../eslint.config.mjs) for service exports and parameters.
