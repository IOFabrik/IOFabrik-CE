import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const source = await readFile(resolve(dirname(fileURLToPath(import.meta.url)), 'check-ladder-visualizer-package.mjs'), 'utf8');
const repository = 'git+https://github.com/IOFabrik/ladder-visualizer.git';
const revision = 'a'.repeat(40);
const dependency = `${repository}#${revision}`;

async function runFixture({ linked = false, installedRevision = revision, missingArtifact, brokenRequire = false } = {}) {
  const directory = await mkdtemp(resolve(tmpdir(), 'plc-package-guard-'));
  try {
    const scripts = resolve(directory, 'src/scripts');
    const installed = resolve(directory, linked ? 'sibling-source' : 'node_modules/ladder-visualizer');
    await mkdir(scripts, { recursive: true });
    await mkdir(installed, { recursive: true });
    await mkdir(resolve(directory, 'node_modules'), { recursive: true });
    if (linked) await symlink(installed, resolve(directory, 'node_modules/ladder-visualizer'), process.platform === 'win32' ? 'junction' : 'dir');
    const json = (file, value) => writeFile(resolve(directory, file), JSON.stringify(value));
    await json('package.json', { dependencies: { 'ladder-visualizer': dependency } });
    await json('package-lock.json', { packages: {
      '': { dependencies: { 'ladder-visualizer': dependency } },
      'node_modules/ladder-visualizer': { resolved: dependency, integrity: 'sha512-fixture' },
    } });
    // npm's hidden lock identifies the package actually installed. Git package
    // entries do not consistently carry a tarball integrity field.
    await json('node_modules/.package-lock.json', { packages: {
      'node_modules/ladder-visualizer': { resolved: `${repository}#${installedRevision}` },
    } });
    await writeFile(resolve(installed, 'package.json'), JSON.stringify({ type: 'module',
      exports: { '.': {
        import: { types: './dist/index.d.ts', default: './dist/index.js' },
        require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
      }, './styles': './dist/styles/index.css' },
    }));
    await mkdir(resolve(installed, 'dist/styles'), { recursive: true });
    const api = 'indexExplodedPreview, loadExplodedPreviewRoutine, prepareBoundedPreviewComparison, diffDocuments';
    const artifacts = {
      'dist/index.js': `export const ${api.split(', ').map(name => `${name}=()=>{}`).join(', ')};`,
      'dist/index.cjs': brokenRequire ? 'throw new Error("Broken public require branch");'
        : `module.exports={${api.split(', ').map(name => `${name}:()=>{}`).join(', ')}};`,
      'dist/index.d.ts': 'export declare function diffDocuments(): unknown;',
      'dist/index.d.cts': 'export declare function diffDocuments(): unknown;',
      'dist/styles/index.css': '.plc-diagram { display: block; }',
    };
    for (const [path, content] of Object.entries(artifacts)) {
      if (path !== missingArtifact) await writeFile(resolve(installed, path), content);
    }
    const script = resolve(scripts, 'check-ladder-visualizer-package.mjs');
    await writeFile(script, source);
    return spawnSync(process.execPath, [script], { encoding: 'utf8' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('accepts the installed immutable Git revision without requiring hidden tarball integrity', async () => {
  const result = await runFixture();
  assert.equal(result.status, 0, result.stderr);
});

test('rejects a linked source package even when its manifest and declared pin match', async () => {
  const result = await runFixture({ linked: true });
  assert.notEqual(result.status, 0, 'A linked source directory passed as the installed immutable package.');
  assert.match(result.stderr, /installed package.*linked source/i);
});

test('rejects an installed Git revision that differs from the committed dependency pin', async () => {
  const result = await runFixture({ installedRevision: 'b'.repeat(40) });
  assert.notEqual(result.status, 0, 'The installed package revision was never checked.');
  assert.match(result.stderr, /installed.*same pinned Git commit/i);
});

for (const path of ['dist/index.js', 'dist/index.cjs', 'dist/index.d.ts', 'dist/index.d.cts', 'dist/styles/index.css']) {
  test(`rejects a missing installed public artifact: ${path}`, async () => {
    const result = await runFixture({ missingArtifact: path });
    assert.notEqual(result.status, 0, `The missing ${path} artifact was never checked.`);
  });
}

test('executes the public require branch instead of accepting a manifest declaration alone', async () => {
  const result = await runFixture({ brokenRequire: true });
  assert.notEqual(result.status, 0, 'A broken public require branch passed installed-package qualification.');
});
