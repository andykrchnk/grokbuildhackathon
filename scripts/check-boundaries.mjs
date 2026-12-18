import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const dependencies = {
    types: [],
    cad: ['types'],
    physics: ['types'],
    evaluation: ['types'],
    agent: ['types'],
    harness: ['types', 'cad', 'physics', 'evaluation'],
    server: ['types', 'agent', 'harness'],
    cli: ['types', 'harness'],
    web: ['types', 'server'],
};

for (const folder of ['apps', 'packages']) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dir = join(folder, entry.name);
        const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
        const allowed = dependencies[entry.name].map((name) => '@repo/' + name);
        const declared = { ...manifest.dependencies, ...manifest.devDependencies };
        for (const name of Object.keys(declared)) {
            if (name.startsWith('@repo/') && !allowed.includes(name)) throw new Error(dir + ' cannot depend on ' + name);
        }
        for (const path of readdirSync(join(dir, 'src'), { recursive: true })) {
            if (!/\.tsx?$/.test(path)) continue;
            const file = join(dir, 'src', path);
            const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
            function visit(node) {
                let specifier;
                if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier;
                if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require'))
                    specifier = node.arguments[0];
                if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) specifier = node.argument.literal;
                if (specifier && ts.isStringLiteral(specifier)) {
                    const name = specifier.text;
                    if (name.startsWith('.') && relative(dir, resolve(dir, 'src', path, '..', name)).startsWith('..'))
                        throw new Error(file + ' crosses a workspace boundary via ' + name);
                    if (name.startsWith('@repo/')) {
                        if (!allowed.includes(name) || !declared[name]) throw new Error(file + ' cannot import ' + name);
                        if (name === '@repo/server') {
                            const clause = ts.isImportDeclaration(node) ? node.importClause : node;
                            const bindings = ts.isImportDeclaration(node) ? clause?.namedBindings : node.exportClause;
                            if (
                                !clause?.isTypeOnly ||
                                clause.name ||
                                !bindings?.elements?.length ||
                                bindings.elements.some((el) => (el.propertyName ?? el.name).text !== 'AppRouter')
                            )
                                throw new Error(file + ' may only import type AppRouter');
                        }
                    }
                }
                ts.forEachChild(node, visit);
            }
            visit(source);
        }
    }
}
