// SPDX-License-Identifier: MIT
// Reproduce the trace profile identity from the runtime source in this distribution.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const revisionPath = 'libs/osu/core/src/gameplay/trace/TraceModelRevision.ts';
const directories = [
  'libs/osu/core/src',
  'libs/osu/math/src',
  'libs/osu-local/osr-reader/src',
  'apps/desktop/frontend/src/app/model',
  'apps/desktop/frontend/src/app/services/analysis',
  'apps/desktop/frontend/src/app/services/common/game',
  'apps/desktop/frontend/src/app/services/common/local',
  'apps/desktop/frontend/src/app/services/core',
  'apps/desktop/main/src/app',
];
const configs = [
  'package.json',
  'yarn.lock',
  'tsconfig.base.json',
  'libs/osu/core/tsconfig.lib.json',
  'libs/osu/math/tsconfig.lib.json',
  'libs/osu-local/osr-reader/tsconfig.lib.json',
];
const testDirectories = new Set(['__tests__', '__fixtures__', '__mocks__', 'test', 'tests', 'fixture', 'fixtures']);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function identity() {
  const files = [...configs];
  function visit(directory) {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const name = path.posix.join(directory, entry.name);
      assert(!entry.isSymbolicLink(), 'Unexpected source link: ' + name);
      if (entry.isDirectory()) {
        if (!testDirectories.has(entry.name)) visit(name);
      } else if (entry.isFile() && /\.(?:ts|tsx|js|cjs|json)$/.test(name) &&
                 !/\.(?:spec|test|test-helper|stories)\./.test(name) && name !== revisionPath) {
        files.push(name);
      }
    }
  }
  directories.forEach(visit);
  const sources = Object.fromEntries(files.sort().map(name => [name, hash(fs.readFileSync(path.join(root, name)))]));
  return { sources, digest: hash(JSON.stringify(sources)) };
}

function render(digest) {
  return '/** Generated from model, analysis and source-admission dependencies. */\n' +
    'export const TRACE_MODEL_SOURCE_REVISION = "' + digest + '";\n';
}

if (require.main === module) {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && args[0] === '--write'), 'Usage: trace-model-identity.cjs [--write]');
  const result = identity();
  const generated = path.join(root, revisionPath);
  if (args[0] === '--write') fs.writeFileSync(generated, render(result.digest));
  assert.equal(fs.readFileSync(generated, 'utf8'), render(result.digest), 'Stale trace model revision');
  console.log(JSON.stringify({ files: Object.keys(result.sources).length, digest: result.digest }));
}

module.exports = { identity };
