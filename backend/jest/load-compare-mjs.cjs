// CJS shim so jest tests can load agent-evals/compare.mjs (an ES module)
// through createRequire(...): ts-jest/jest parses required files as CJS and
// cannot handle `export` syntax, and dynamic import() needs --experimental-vm-
// modules. This shim evaluates the module source in CJS form and exports its
// public functions. Only used via jest moduleNameMapper; the real ESM file is
// what Node runs in production and what the node:test suite exercises.
const { readFileSync } = require('fs');
const { join } = require('path');

const comparePath = join(__dirname, '..', '..', 'agent-evals', 'compare.mjs');
const source = readFileSync(comparePath, 'utf8');
const cjsSource = `${source
  .replace(/export function (\w+)/g, 'function $1')
  .replace(/export \{[^}]*\}/g, '')}\nmodule.exports = { compareReports, formatComparison };`;

const module_ = { exports: {} };
// eslint-disable-next-line no-new-func
new Function('module', 'exports', 'require', cjsSource)(module_, module_.exports, require);
module.exports = module_.exports;