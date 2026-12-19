#!/usr/bin/env node
// Periodic review of redundant unit tests. See scripts/test-redundancy/README.md.
//
//   node scripts/test-redundancy/run.mjs coverage [--target src/features/ai-task]
//   node scripts/test-redundancy/run.mjs mutation [--target ...] [--shard 1/2] [--concurrency N] [--timeout-ms N]
//                                           [--isolate a.ts,b.ts [--isolated]]
//   node scripts/test-redundancy/run.mjs report   [--target ...]
//
// Everything goes to tmp/test-redundancy/<area>/ (gitignored):
//   tests.txt                       unit test files that import the target
//   per-test/                       per-test coverage (coverage)
//   shard-<i>-of-<n>/mutation.json  Stryker report of that shard (mutation)
//   report.md, tests.csv            merged result (every mode ends with it)
// --shard i/n splits the target's files into n parts of about the same size, so
// the mutation run can be spread over machines. Copy every shard's
// mutation.json into one machine's area folder (same layout), then run `report`.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const [mode, ...rest] = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : fallback;
};
if (!['coverage', 'mutation', 'report'].includes(mode)) {
  console.error('usage: run.mjs coverage|mutation|report [--target src/features/ai-task] [--shard i/n] [--concurrency N]');
  process.exit(2);
}
const target = opt('--target', 'src/features/ai-task').replace(/\/$/, '');
const outDir = path.join(root, 'tmp/test-redundancy', target.replace(/^src\//, '').replaceAll('/', '-'));
fs.mkdirSync(outDir, { recursive: true });

function walk(dir, keep, skipDirs = []) {
  const found = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!skipDirs.includes(e.name)) found.push(...walk(p, keep, skipDirs));
    } else if (keep(p)) found.push(path.relative(root, p));
  }
  return found.sort();
}

// Unit test files that import the target (by its path under src/).
const needle = target.replace(/^src\//, '');
const testFiles = walk(
  path.join(root, 'tests'),
  (p) => /\.test\.tsx?$/.test(p) && !p.includes('.integration.') && fs.readFileSync(p, 'utf8').includes(needle),
  ['e2e', 'guardrails'],
);
const listFile = path.join(outDir, 'tests.txt');
// `report` may run while a mutation stage is using this list, so leave it alone.
if (mode !== 'report') fs.writeFileSync(listFile, testFiles.join('\n') + '\n');

// Tests that check how the plugin strips Claude Code's own markers from child
// processes fail when this itself runs inside Claude Code, so drop them here.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(CLAUDE|AI_AGENT)/.test(k)),
);
Object.assign(env, { REDUNDANCY_TARGET: target, REDUNDANCY_TEST_LIST: listFile, REDUNDANCY_OUT: outDir });
const bin = (name) => path.join(root, 'node_modules/.bin', name);
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: root, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

if (mode === 'coverage') {
  console.log(`${testFiles.length} test files import ${target}`);
  fs.rmSync(path.join(outDir, 'per-test'), { recursive: true, force: true });
  run(bin('jest'), ['-c', 'scripts/test-redundancy/jest.coverage.config.cjs']);
}

if (mode === 'mutation') {
  const [i, n] = opt('--shard', '1/1').split('/').map(Number);
  if (!(n >= 1 && i >= 1 && i <= n)) {
    console.error('--shard must be i/n with 1 <= i <= n');
    process.exit(2);
  }
  // Largest files first, each into the lightest shard: shards of about equal size.
  const sources = walk(path.join(root, target), (p) => p.endsWith('.ts') && !p.endsWith('.d.ts'))
    .map((f) => ({ f, size: fs.statSync(path.join(root, f)).size }))
    .sort((a, b) => b.size - a.size || a.f.localeCompare(b.f));
  const bins = Array.from({ length: n }, () => ({ size: 0, files: [] }));
  for (const s of sources) {
    const lightest = bins.reduce((a, b) => (b.size < a.size ? b : a));
    lightest.size += s.size;
    lightest.files.push(s.f);
  }
  // Code that kills process groups can, once mutated, kill Stryker itself and
  // lose the whole run. --isolate takes those files out of the shard;
  // --isolated runs only them, in a folder of their own, to be done last.
  // Applied after the split, so the shards stay the same either way.
  const risky = (opt('--isolate', '') || '').split(',').filter(Boolean);
  let files = bins[i - 1].files;
  let dirName = `shard-${i}-of-${n}`;
  if (rest.includes('--isolated')) {
    files = sources.map((s) => s.f).filter((f) => risky.includes(f));
    dirName = 'isolated';
  } else {
    files = files.filter((f) => !risky.includes(f));
  }
  const shardDir = path.join(outDir, dirName);
  fs.mkdirSync(shardDir, { recursive: true });
  env.REDUNDANCY_SHARD_OUT = shardDir;
  env.REDUNDANCY_MUTATE = JSON.stringify(files);
  console.log(`${dirName}: ${files.length} of ${sources.length} files in ${target}, ${testFiles.length} test files`);
  const args = ['run', 'scripts/test-redundancy/stryker.config.mjs'];
  const c = opt('--concurrency');
  if (c) args.push('--concurrency', c);
  const t = opt('--timeout-ms');
  if (t) args.push('--timeoutMS', t);
  run(bin('stryker'), args);
}

// Merge whatever results are in the area folder.
const analyse = ['scripts/test-redundancy/analyze.mjs', '--scope', 'tests/', '--csv', path.join(outDir, 'tests.csv')];
if (fs.existsSync(path.join(outDir, 'per-test'))) analyse.push('--coverage', path.join(outDir, 'per-test'));
const shards = fs.readdirSync(outDir).filter((d) => /^(shard-\d+-of-\d+|isolated)$/.test(d)).sort();
for (const d of shards) {
  const f = path.join(outDir, d, 'mutation.json');
  if (fs.existsSync(f)) analyse.push('--mutation', f);
}
const r = spawnSync(process.execPath, analyse, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });
if (r.status !== 0) {
  process.stderr.write(r.stderr);
  process.exit(r.status ?? 1);
}
fs.writeFileSync(path.join(outDir, 'report.md'), r.stdout);
console.log(`report: ${path.relative(root, path.join(outDir, 'report.md'))} (${shards.length} mutation shard(s))`);
