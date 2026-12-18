import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

import { ESLint } from 'eslint';
import * as prettier from 'prettier';

// The hook adds spacing after Prettier runs. Check that final form without editing the worktree.
const eslint = new ESLint({ fix: true });
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.ts', '*.tsx'], { encoding: 'utf8' });

for (const filePath of files.split('\0').filter(existsSync)) {
    const { ignored } = await prettier.getFileInfo(filePath, { ignorePath: ['.gitignore', '.prettierignore'] });
    if (ignored || (await eslint.isPathIgnored(filePath))) continue;

    const source = await readFile(filePath, 'utf8');
    const formatted = await prettier.format(source, { ...(await prettier.resolveConfig(filePath)), filepath: filePath });
    const [result] = await eslint.lintText(formatted, { filePath });

    if (result.errorCount || (result.output ?? formatted) !== source) {
        console.error(filePath, result.messages.map(({ message }) => message).join(', ') || 'Run Prettier then ESLint --fix');
        process.exitCode = 1;
    }
}
