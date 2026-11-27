import fs from 'node:fs';
import path from 'node:path';

import { rollup } from 'rollup';

const root = path.resolve(import.meta.dirname, '../..');

const result = await rollup({
  input: [path.resolve(root, 'esm/index.js')],
  onwarn(warning, warn) {
    if (warning.code === 'MISSING_EXPORT') {return;}
    warn(warning);
  },
});
// Rollup only adds and replaces files, so a module that moved or was removed in esm/ would stay
// behind in cjs/ and ship with the package. cjs/ is entirely generated.
fs.rmSync(path.resolve(root, 'cjs'), { force: true, recursive: true });
await result.write({
  dir: path.resolve(root, 'cjs'),
  exports: 'named',
  format: 'cjs',
  generatedCode: {
    constBindings: true,
  },
  preserveModules: true,
});

fs.writeFileSync(path.resolve(root, 'cjs/package.json'), '{\n  "type": "commonjs"\n}\n', 'utf8');

console.log('cjs module written');
