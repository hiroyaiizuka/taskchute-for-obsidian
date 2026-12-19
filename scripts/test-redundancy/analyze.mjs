#!/usr/bin/env node
// Finds unit tests that add nothing measurable, in two views:
//   --coverage <dir>   per-test coverage written by per-test-coverage-env.js
//                      (a test's set = the statements it executes)
//   --mutation <file>  Stryker JSON report run with disableBail (repeatable:
//                      one per shard, merged)
//                      (a test's set = the mutants it kills)
// For each view it reports
//   - subsumed: the test's set is contained in one other test's set
//   - greedy cover: a small set of tests that still covers / kills everything
//     (set cover, greedy approximation); the rest are removal candidates
// Output: Markdown summary on stdout, CSV per test with --csv <file>.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const opts = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const scope = opt('--scope') ?? 'tests/'; // only tests under this path are candidates

function loadCoverage(dir) {
  const sets = new Map();
  for (const f of fs.readdirSync(dir)) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const [name, rec] of Object.entries(d.tests)) {
      if (rec.failed) continue;
      sets.set(`${d.file} :: ${name}`, new Set(rec.hit));
    }
  }
  return sets;
}

// Several reports (one per shard) are merged; test ids are local to a report,
// so tests are matched across reports by file and name.
function loadMutation(files) {
  const sets = new Map();
  // Timed-out mutants name no killing test, so they are left out of the sets.
  // A test that covers one may detect it only by hanging: count them per test,
  // so such tests are shown as unsure rather than as candidates.
  const timeouts = new Map();
  // Mutants each test runs through: a test covering none is unmeasured, not useless.
  const covered = new Map();
  let total = 0;
  let killed = 0;
  for (const file of files) {
    const report = JSON.parse(fs.readFileSync(file, 'utf8'));
    const names = new Map();
    for (const [tf, t] of Object.entries(report.testFiles ?? {})) {
      for (const test of t.tests) {
        const name = `${path.isAbsolute(tf) ? path.relative(process.cwd(), tf) : tf} :: ${test.name}`;
        names.set(test.id, name);
        if (!sets.has(name)) sets.set(name, new Set());
      }
    }
    for (const [src, f] of Object.entries(report.files)) {
      for (const m of f.mutants) {
        total++;
        for (const id of m.coveredBy ?? []) {
          const n = names.get(id);
          if (n) covered.set(n, (covered.get(n) ?? 0) + 1);
        }
        if (m.status === 'Timeout') {
          for (const id of m.coveredBy ?? []) {
            const n = names.get(id);
            if (n) timeouts.set(n, (timeouts.get(n) ?? 0) + 1);
          }
        }
        if (m.status !== 'Killed' || !m.killedBy?.length) continue;
        killed++;
        for (const id of m.killedBy) sets.get(names.get(id))?.add(`${src}#${m.id}`);
      }
    }
  }
  return { sets, total, killed, timeouts, covered };
}

function analyse(sets) {
  const posting = new Map();
  for (const [t, s] of sets) for (const e of s) {
    if (!posting.has(e)) posting.set(e, []);
    posting.get(e).push(t);
  }
  const result = new Map();
  for (const [t, s] of sets) {
    let unique = 0;
    for (const e of s) if (posting.get(e).length === 1) unique++;
    let subsumedBy = null;
    if (s.size > 0) {
      // Tests that contain every element of s: intersect posting lists, rarest first.
      const elems = [...s].sort((a, b) => posting.get(a).length - posting.get(b).length);
      let cand = new Set(posting.get(elems[0]));
      cand.delete(t);
      for (const e of elems.slice(1)) {
        if (cand.size === 0) break;
        const p = new Set(posting.get(e));
        cand = new Set([...cand].filter((u) => p.has(u)));
      }
      // Equal sets: only the later name is reported, so one copy survives.
      for (const u of cand) {
        if (sets.get(u).size > s.size || u < t) { subsumedBy = u; break; }
      }
    }
    result.set(t, { size: s.size, unique, subsumedBy, inCover: false });
  }
  // Greedy set cover.
  const uncovered = new Set(posting.keys());
  const gain = new Map([...sets].map(([t, s]) => [t, s.size]));
  while (uncovered.size > 0) {
    let best = null;
    let bestGain = 0;
    for (const [t, g] of gain) if (g > bestGain || (g === bestGain && best && t < best)) { best = t; bestGain = g; }
    if (!best || bestGain === 0) break;
    result.get(best).inCover = true;
    gain.delete(best);
    for (const e of sets.get(best)) {
      if (!uncovered.delete(e)) continue;
      for (const u of posting.get(e)) if (gain.has(u)) gain.set(u, gain.get(u) - 1);
    }
  }
  return { result, universe: posting.size };
}

function report(title, sets, extra = '', timeouts = new Map(), covered = null) {
  const { result, universe } = analyse(sets);
  for (const [t, r] of result) {
    r.timeouts = timeouts.get(t) ?? 0;
    r.covered = covered ? covered.get(t) ?? 0 : null;
  }
  const inScope = [...result].filter(([t]) => t.startsWith(scope));
  const empty = inScope.filter(([, r]) => r.size === 0);
  const subsumed = inScope.filter(([, r]) => r.size > 0 && r.subsumedBy);
  const cover = [...result.values()].filter((r) => r.inCover).length;
  const outOfCover = inScope.filter(([, r]) => !r.inCover);
  const byFile = new Map();
  for (const [t, r] of inScope) {
    const f = t.split(' :: ')[0];
    const v = byFile.get(f) ?? { total: 0, empty: 0, subsumed: 0, outOfCover: 0 };
    v.total++;
    if (r.size === 0) v.empty++;
    else if (r.subsumedBy) v.subsumed++;
    if (!r.inCover) v.outOfCover++;
    byFile.set(f, v);
  }
  const lines = [
    `## ${title}`,
    '',
    extra,
    `- tests: ${result.size} (in scope ${scope}: ${inScope.length}), elements: ${universe}`,
    `- set to nothing (adds no element): ${empty.length}`,
    `- subsumed by one other test: ${subsumed.length}`,
    ...(timeouts.size
      ? [
          `- nothing, but covering no mutant at all (unmeasured, not useless): ${empty.filter(([, r]) => r.covered === 0).length}`,
          `- candidates (nothing or subsumed, covering mutants, none of them timed out): ${[...empty, ...subsumed].filter(([, r]) => r.timeouts === 0 && r.covered > 0).length}`,
        ]
      : []),
    `- greedy cover keeps ${cover} tests; out of cover (in scope): ${outOfCover.length}`,
    '',
    '| file | tests | nothing | subsumed | out of cover |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...[...byFile]
      .sort((a, b) => b[1].outOfCover - a[1].outOfCover)
      .map(([f, v]) => `| ${f} | ${v.total} | ${v.empty} | ${v.subsumed} | ${v.outOfCover} |`),
    '',
  ];
  return { text: lines.filter((l) => l !== undefined).join('\n'), result };
}

const csvRows = new Map();
const out = [];
const cov = opt('--coverage');
if (cov) {
  const r = report('Coverage (statements executed)', loadCoverage(cov));
  out.push(r.text);
  for (const [t, v] of r.result) csvRows.set(t, { ...(csvRows.get(t) ?? {}), cov: v });
}
const mut = opts('--mutation');
if (mut.length) {
  const { sets, total, killed, timeouts, covered } = loadMutation(mut);
  const r = report('Mutation (mutants killed)', sets, `- mutants: ${total}, killed: ${killed}`, timeouts, covered);
  out.push(r.text);
  for (const [t, v] of r.result) csvRows.set(t, { ...(csvRows.get(t) ?? {}), mut: v });
}
console.log(out.join('\n'));

const csv = opt('--csv');
if (csv) {
  const q = (s) => `"${String(s ?? '').replaceAll('"', '""')}"`;
  const head = 'file,test,cov_size,cov_unique,cov_subsumed_by,cov_in_cover,mut_size,mut_unique,mut_subsumed_by,mut_in_cover,mut_timeouts_covered,mut_mutants_covered';
  const rows = [...csvRows]
    .filter(([t]) => t.startsWith(scope))
    .map(([t, { cov: c, mut: m }]) => {
      const [file, ...rest] = t.split(' :: ');
      return [q(file), q(rest.join(' :: ')), c?.size, c?.unique, q(c?.subsumedBy), c?.inCover, m?.size, m?.unique, q(m?.subsumedBy), m?.inCover, m?.timeouts, m?.covered].join(',');
    });
  fs.writeFileSync(csv, [head, ...rows].join('\n') + '\n');
}
