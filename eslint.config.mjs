import stylistic from '@stylistic/eslint-plugin';
import importX from 'eslint-plugin-import-x';
import tseslint from 'typescript-eslint';

const arrayDeduplicationRestrictions = [
    {
        selector: "ArrayExpression[elements.length=1] > SpreadElement > NewExpression[callee.name='Set'][arguments.length=1]",
        message: 'Use Lodash uniq(values) for array deduplication. Keep Set for membership checks.',
    },
    {
        selector:
            "CallExpression[callee.type='MemberExpression'][callee.computed=false][callee.object.name='Array'][callee.property.name='from'] > NewExpression[callee.name='Set'][arguments.length=1]:first-child",
        message: 'Use Lodash uniq(values) for array deduplication; map the values separately when needed.',
    },
];

// Target named functions, not inline callbacks such as map((item, index) => ...).
const serviceFunctionSelector = ':matches(FunctionDeclaration, VariableDeclarator > ArrowFunctionExpression, VariableDeclarator > FunctionExpression)';

const serviceRestrictions = [
    ...arrayDeduplicationRestrictions,
    {
        selector: `${serviceFunctionSelector}[params.length>1], ${serviceFunctionSelector}[params.length=1]:not([params.0.type='ObjectPattern']):not([params.0.type='AssignmentPattern'][params.0.left.type='ObjectPattern'])`,
        message: 'Use one destructured object parameter for service inputs. Parameterless functions and inline callbacks are allowed.',
    },
    {
        selector: 'ExportDefaultDeclaration',
        message: 'Expose a named $$serviceName object instead of a default service export.',
    },
];

// padded-blocks also pads the closing brace; we only pad the opening.
const blockOpeningNewline = {
    meta: {
        type: 'layout',
        fixable: 'whitespace',
        schema: [],
        messages: { missing: 'Add a blank line after the opening block brace.' },
    },
    create(context) {
        return {
            BlockStatement(node) {
                const opening = context.sourceCode.getFirstToken(node);
                const content = context.sourceCode.getTokenAfter(opening, { includeComments: true });

                if (!content || (content.type === 'Punctuator' && content.value === '}') || node.loc.start.line === node.loc.end.line) return;
                if (content.loc.start.line > opening.loc.end.line + 1) return;

                context.report({
                    node,
                    loc: opening.loc,
                    messageId: 'missing',
                    fix(fixer) {
                        const newline = context.sourceCode.text.includes('\r\n') ? '\r\n' : '\n';

                        return fixer.insertTextAfter(opening, newline.repeat(content.loc.start.line === opening.loc.end.line ? 2 : 1));
                    },
                });
            },
        };
    },
};

export default [
    {
        ignores: ['**/build/**', '**/coverage/**', '**/dist/**', '**/node_modules/**', '**/src/paraglide/**', '**/routeTree.gen.ts'],
    },
    {
        files: ['**/*.{ts,tsx}'],
        languageOptions: {
            parser: tseslint.parser,
            parserOptions: {
                ecmaFeatures: { jsx: true },
                ecmaVersion: 'latest',
                sourceType: 'module',
            },
        },
        plugins: {
            '@stylistic': stylistic,
            'import-x': importX,
            repo: { rules: { 'block-opening-newline': blockOpeningNewline } },
        },
        rules: {
            'no-restricted-syntax': ['warn', ...arrayDeduplicationRestrictions],
            'repo/block-opening-newline': 'warn',
            '@stylistic/padding-line-between-statements': [
                'warn',
                { blankLine: 'always', prev: 'import', next: '*' },
                { blankLine: 'any', prev: 'import', next: 'import' },
                { blankLine: 'always', prev: '*', next: ['const', 'let', 'var'] },
                { blankLine: 'always', prev: ['const', 'let', 'var'], next: '*' },
                { blankLine: 'always', prev: 'block-like', next: '*' },
                { blankLine: 'always', prev: '*', next: ['if', 'for', 'while', 'do', 'switch', 'try'] },
                { blankLine: 'always', prev: '*', next: 'return' },
            ],
            'import-x/order': [
                'error',
                {
                    groups: ['builtin', 'external', 'internal', 'parent', 'sibling', 'index', 'object', 'type'],
                    pathGroups: [
                        { pattern: '@/**', group: 'internal' },
                        { pattern: '@repo/**', group: 'internal' },
                    ],
                    pathGroupsExcludedImportTypes: ['builtin'],
                    'newlines-between': 'always',
                },
            ],
        },
    },
    {
        files: ['apps/server/src/services/**/*.{ts,tsx}'],
        rules: {
            'no-restricted-syntax': [
                'warn',
                ...serviceRestrictions,
                {
                    selector:
                        'ExportNamedDeclaration > FunctionDeclaration, ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > :matches(ArrowFunctionExpression, FunctionExpression)',
                    message: 'Keep service functions local and expose public methods through the $$serviceName object.',
                },
            ],
        },
    },
    {
        files: ['apps/server/src/services/**/*.pipeline.ts'],
        rules: {
            'no-restricted-syntax': ['warn', ...serviceRestrictions],
        },
    },
];
