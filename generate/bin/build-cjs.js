import fs from 'node:fs';
import path from 'node:path';

import { rollup } from 'rollup';

const root = path.resolve(import.meta.dirname, '../..');

const result = await rollup({
  // The Inspect registration entry is also exposed as `require('kensington/inspect')`
  // and shares the CommonJS runtime's reactive modules.
  input: [path.resolve(root, 'esm/index.js'), path.resolve(root, 'esm/inspect-register.js')],
  onwarn(warning, warn) {
    if (warning.code === 'MISSING_EXPORT') {return;}
    warn(warning);
  },
  plugins: [{
    // Rollup's own import.meta.url for CommonJS resolves against document.baseURI whenever a
    // document exists. Under jsdom, as in jest-environment-jsdom, that is about:blank, where
    // new URL() throws on require('kensington'). CommonJS runs in Node, so the file path is
    // the answer, and with no __filename the modules fall back to an empty URL. The URL is built
    // by hand, as pathToFileURL would, because a require('url') here makes a CommonJS consumer
    // bundled for the browser fail to resolve it. Backslashes become slashes, a drive letter gets
    // a leading slash, and a UNC path keeps its host.
    name: 'commonjs-import-meta-url',
    resolveImportMeta(property) {
      const file = String.raw`__filename.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/').replace(/^\/\//, '')`;
      const escapes = String.raw`.replace(/#/g, '%23').replace(/\?/g, '%3F')`;
      const url = `(typeof __filename === 'string' ? 'file://' + encodeURI(${file})${escapes} : '')`;
      if (property === 'url') {
        return url;
      }
      // A bare import.meta, as in typeof import.meta, would otherwise get Rollup's own url.
      return property === null ? `({ url: ${url} })` : null;
    },
  }],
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

// The root declarations are ES modules because package.json sets the type to module, so a
// CommonJS consumer compiled with module node16 cannot require them. A copy under cjs/, whose
// package.json sets the type to commonjs, declares the same exports as CommonJS. The default
// export matches the exports.default that Rollup writes.
fs.copyFileSync(path.resolve(root, 'types.d.ts'), path.resolve(root, 'cjs/index.d.ts'));
fs.copyFileSync(path.resolve(root, 'attributes.d.ts'), path.resolve(root, 'cjs/attributes.d.ts'));

console.log('cjs module written');
