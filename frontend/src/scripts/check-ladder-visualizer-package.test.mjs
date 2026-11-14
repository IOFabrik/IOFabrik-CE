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

async function runFixture({ linked = false, installedRevision = revision } = {}) {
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
    await writeFile(resolve(installed, 'package.json'), JSON.stringify({
      exports: { '.': { import: './dist/index.js' }, './styles': './dist/styles/index.css' },
    }));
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
