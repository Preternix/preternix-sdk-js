// Builds dist/: compiles src/ with tsc, then copies the column mapper and its types next to the output.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const tsc = require.resolve('typescript/bin/tsc');

rmSync(join(root, 'dist'), { recursive: true, force: true });
execFileSync(process.execPath, [tsc, '-p', join(root, 'tsconfig.build.json')], { stdio: 'inherit', cwd: root });
mkdirSync(join(root, 'dist/vendor'), { recursive: true });
for (const file of ['preternix_compat.mjs', 'preternix_compat.d.mts']) {
  copyFileSync(join(root, 'src/vendor', file), join(root, 'dist/vendor', file));
}
console.log('built dist/');
