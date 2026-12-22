import ts from 'typescript';

import { DesignSourceZod, DesignFormatError, IdentifierZod, type DesignSource } from '@repo/types';

// Parse one in-memory module. No dependency resolution, filesystem reads or evaluation.
function geometryMap(text: string, required: string[]): { keys: Set<string>; design: string } {

    const file = ts.createSourceFile('design.ts', text, ts.ScriptTarget.Latest, true);

    const program = ts.createProgram(
        [file.fileName],
        { noLib: true, noResolve: true, types: [], noEmit: true },
        {
            getSourceFile: (name) => (name === file.fileName ? file : undefined),
            fileExists: (name) => name === file.fileName,
            readFile: (name) => (name === file.fileName ? text : undefined),
            getDefaultLibFileName: () => '',
            getCurrentDirectory: () => '/',
            getCanonicalFileName: (name) => name,
            useCaseSensitiveFileNames: () => true,
            getNewLine: () => '\n',
            writeFile: () => {},
        },
    );

    const [diagnostic] = program.getSyntacticDiagnostics(file);

    if (diagnostic) {

        const line = file.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line + 1;

        throw new DesignFormatError('design.ts: invalid TypeScript on line ' + line + ': ' + ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ').slice(0, 200));
    }

    const functions = file.statements.filter(ts.isFunctionDeclaration).filter((fn) => fn.name?.text === 'design');

    const [fn] = functions;

    if (
        functions.length !== 1 ||
        !fn.body ||
        fn.parameters.length ||
        fn.asteriskToken ||
        !fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
        fn.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword || m.kind === ts.SyntaxKind.AsyncKeyword)
    ) {

        throw new DesignFormatError('design.ts: expected export function design()');
    }

    const last = fn.body.statements.at(-1);

    if (!last || !ts.isReturnStatement(last) || !last.expression || !ts.isObjectLiteralExpression(last.expression))
        throw new DesignFormatError('design.ts: end design() with return { partName, ... }');

    function checkModule(node: ts.Node) {

        if (
            (ts.isImportDeclaration(node) && (!ts.isStringLiteral(node.moduleSpecifier) || node.moduleSpecifier.text !== 'replicad')) ||
            ts.isImportEqualsDeclaration(node) ||
            (ts.isExportDeclaration(node) && node.moduleSpecifier) ||
            (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')))
        )
            throw new DesignFormatError('design.ts: use static imports from replicad only');

        if (ts.isReturnStatement(node) && node !== last && ts.findAncestor(node, ts.isFunctionLike) === fn)
            throw new DesignFormatError('design.ts: return the geometry map once at the end of design()');
        ts.forEachChild(node, checkModule);
    }

    checkModule(file);

    const checker = program.getTypeChecker();

    // A common generated draft wraps a complete geometry map in { body }.
    // Inline only the immediately preceding const with simple named values.
    const [wrapper] = last.expression.properties;

    const previous = fn.body.statements.at(-2);

    if (
        last.expression.properties.length === 1 &&
        ts.isShorthandPropertyAssignment(wrapper) &&
        wrapper.name.text === 'body' &&
        !required.includes('body') &&
        previous &&
        ts.isVariableStatement(previous) &&
        previous.declarationList.flags & ts.NodeFlags.Const &&
        previous.declarationList.declarations.length === 1
    ) {

        const [decl] = previous.declarationList.declarations;

        const map = decl.initializer;

        if (
            ts.isIdentifier(decl.name) &&
            decl.name.text === 'body' &&
            map &&
            ts.isObjectLiteralExpression(map) &&
            map.properties.every((prop) => ts.isShorthandPropertyAssignment(prop) || (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.initializer)))
        ) {

            const flat = text.slice(0, previous.getStart(file)) + 'return ' + map.getText(file) + text.slice(last.expression.end);

            return geometryMap(flat, required);
        }
    }

    const keys = new Set<string>();

    for (const entry of last.expression.properties) {

        if (
            !(ts.isPropertyAssignment(entry) || ts.isShorthandPropertyAssignment(entry)) ||
            !(ts.isIdentifier(entry.name) || ts.isStringLiteral(entry.name)) ||
            !IdentifierZod.safeParse(entry.name.text).success ||
            keys.has(entry.name.text)
        )
            throw new DesignFormatError('design.ts: use unique, explicit geometry keys');

        if (ts.isShorthandPropertyAssignment(entry) && !checker.getShorthandAssignmentValueSymbol(entry))
            throw new DesignFormatError('design.ts: undeclared geometry ' + entry.name.text);

        if (ts.isPropertyAssignment(entry) && ts.isIdentifier(entry.initializer) && !checker.getSymbolAtLocation(entry.initializer))
            throw new DesignFormatError('design.ts: undeclared geometry for ' + entry.name.text);
        keys.add(entry.name.text);
    }

    return { keys, design: text };
}

export function validateSource(input: unknown): DesignSource {

    const result = DesignSourceZod.safeParse(input);

    if (!result.success) {

        const issue = result.error.issues[0];

        if (issue.path[0] === 'design') throw new DesignFormatError('design.ts: missing design');
        throw new DesignFormatError('assembly.json: invalid ' + (issue.path.slice(1).join('.') || 'document'));
    }

    const { keys, design } = geometryMap(
        result.data.design,
        result.data.assembly.parts.map((p) => p.geometry),
    );

    for (const part of result.data.assembly.parts) {

        if (!keys.has(part.geometry))
            throw new DesignFormatError(
                'design.ts: missing geometry for ' +
                    part.id +
                    ' (' +
                    part.geometry +
                    '). Return a flat object with these keys: ' +
                    result.data.assembly.parts.map((p) => p.geometry).join(', '),
            );
    }

    return { ...result.data, design };
}
