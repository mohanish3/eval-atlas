import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const cliPath = fileURLToPath(new URL('./cli.mjs', import.meta.url));

// The compare subcommand lives in a pure module (compare.mjs) that does not
// exist yet; surface its absence as a test assertion failure, not a load crash.
const loadCompare = async () => {
  try {
    return (await import('./compare.mjs')).compareReports;
  } catch (error) {
    assert.fail(`compare subcommand not implemented (cannot load ./compare.mjs): ${error.message ?? error}`);
  }
};

const trial = (taskId, n, status, score) => ({ runId: 'r', suiteId: 's', taskId, trial: n, model: 'm', status, score });

// A: task-a passes twice, task-b fails twice, task-c ungraded.
const reportA = {
  runId: 'run-a', suiteId: 'suite-1', model: 'model-a',
  summary: { k: 2, tasks: 3, eligibleTasks: 2, trials: 6, passed: 2, failed: 2, ungraded: 2, errors: 0, meanScore: 0.5, passAtK: 0.5, passAllK: 0.5 },
  trials: [
    trial('task-a', 1, 'passed', 1), trial('task-a', 2, 'passed', 1),
    trial('task-b', 1, 'failed', 0), trial('task-b', 2, 'failed', 0),
    trial('task-c', 1, 'ungraded', null), trial('task-c', 2, 'ungraded', null),
  ],
};

// B: task-a fails, task-b passes, task-c missing, task-d fully ungraded (excluded).
const reportB = {
  runId: 'run-b', suiteId: 'suite-1', model: 'model-b',
  summary: { k: 2, tasks: 3, eligibleTasks: 1, trials: 6, passed: 2, failed: 2, ungraded: 2, errors: 0, meanScore: 0.5, passAtK: 1, passAllK: 0 },
  trials: [
    trial('task-a', 1, 'failed', 0), trial('task-a', 2, 'failed', 0),
    trial('task-b', 1, 'passed', 1), trial('task-b', 2, 'passed', 1),
    trial('task-d', 1, 'ungraded', null), trial('task-d', 2, 'ungraded', null),
  ],
};

test('compare classifies per-task transitions across both, improved, regressed and missing tasks', async () => {
  const compareReports = await loadCompare();
  const comparison = compareReports(reportA, reportB);
  const byTask = Object.fromEntries(comparison.tasks.map(row => [row.taskId, row]));
  assert.equal(byTask['task-a'].transition, 'regressed'); // passed in A, failed in B
  assert.equal(byTask['task-b'].transition, 'improved'); // failed in A, passed in B
  assert.equal(byTask['task-c'].transition, 'missing'); // present in A, absent in B
  assert.equal(byTask['task-d'].transition, 'missing'); // absent in A, present in B
  assert.equal(byTask['task-d'].inA, false);
  assert.equal(byTask['task-d'].inB, true);
  assert.equal(comparison.regressions.length, 1);
  assert.deepEqual(comparison.regressions.map(row => row.taskId), ['task-a']);
});

test('ungraded tasks never count as regressions or improvements', async () => {
  const compareReports = await loadCompare();
  const comparison = compareReports(reportA, reportA);
  const byTask = Object.fromEntries(comparison.tasks.map(row => [row.taskId, row]));
  assert.equal(byTask['task-c'].transition, 'unchanged'); // ungraded in both
  assert.equal(byTask['task-c'].regression, false);
  assert.equal(byTask['task-a'].transition, 'unchanged');
  assert.equal(byTask['task-b'].transition, 'unchanged');
  assert.equal(comparison.regressions.length, 0);
});

test('self-comparison yields zero deltas and no regressions', async () => {
  const compareReports = await loadCompare();
  const comparison = compareReports(reportA, reportA);
  assert.deepEqual(comparison.deltas, { meanScore: 0, passAtK: 0, passAllK: 0 });
  assert.equal(comparison.regressions.length, 0);
  assert.equal(comparison.a.runId, comparison.b.runId);
  assert.equal(comparison.a.model, comparison.b.model);
});

test('rollup deltas follow B minus A and ungraded tasks stay out of the rollups', async () => {
  const compareReports = await loadCompare();
  const comparison = compareReports(reportA, reportB);
  // A eligible: task-a any=1 all=1, task-b any=0 all=0 -> passAtK 0.5, passAllK 0.5
  // B eligible: task-a any=0 all=0, task-b any=1 all=1 -> passAtK 0.5, passAllK 0.5
  // task-c and task-d are fully ungraded in every run they appear in, so they are excluded.
  assert.equal(comparison.deltas.passAtK, 0);
  assert.equal(comparison.deltas.passAllK, 0);
  assert.equal(comparison.deltas.meanScore, 0);
  assert.equal(comparison.a.eligibleTasks, 2);
  assert.equal(comparison.b.eligibleTasks, 1);
  assert.ok(Object.hasOwn(comparison.deltas, 'meanScore'));
  assert.ok(Object.hasOwn(comparison.deltas, 'passAtK'));
  assert.ok(Object.hasOwn(comparison.deltas, 'passAllK'));
});

test('null rollups (no eligible tasks) produce null deltas, not NaN', async () => {
  const compareReports = await loadCompare();
  const partial = { runId: 'r', suiteId: 's', model: 'm', summary: {}, trials: [trial('task-a', 1, 'ungraded', null)] };
  const comparison = compareReports(partial, partial);
  assert.equal(comparison.deltas.meanScore, null);
  assert.equal(comparison.deltas.passAtK, null);
  assert.equal(comparison.deltas.passAllK, null);
});

test('cli compare prints a readable report and exits 0 when only improvements occur', async (t) => {
  const compareReports = await loadCompare();
  assert.ok(compareReports, 'compareReports must be exported from ./compare.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'eval-atlas-compare-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const improvedA = { ...reportA, trials: reportA.trials.map(row => row.taskId === 'task-a'
    ? { ...row, status: 'failed', score: 0 } : row) };
  const improvedB = { ...reportB, trials: reportB.trials.filter(row => row.taskId !== 'task-d') };
  const pathA = join(dir, 'a.json');
  const pathB = join(dir, 'b.json');
  const outPath = join(dir, 'out.json');
  await writeFile(pathA, JSON.stringify(improvedA));
  await writeFile(pathB, JSON.stringify(improvedB));
  let stdout;
  try {
    ({ stdout } = await run(process.execPath, [cliPath, 'compare', pathA, pathB, '--out', outPath]));
  } catch (error) {
    assert.fail(`cli compare should succeed on improvements-only reports: ${error.message ?? error}`);
  }
  assert.match(stdout, /suite-1/);
  assert.match(stdout, /model-a/);
  assert.match(stdout, /model-b/);
  assert.match(stdout, /improved/i);
  const written = JSON.parse(await readFile(outPath, 'utf8'));
  assert.equal(written.regressions.length, 0);
  assert.equal(written.tasks.length, 3);
});

test('cli compare exits non-zero only when a task regresses, and exit 0 for identical reports', async (t) => {
  const compareReports = await loadCompare();
  assert.ok(compareReports, 'compareReports must be exported from ./compare.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'eval-atlas-compare-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pathA = join(dir, 'a.json');
  const pathB = join(dir, 'b.json');
  await writeFile(pathA, JSON.stringify(reportA));
  await writeFile(pathB, JSON.stringify(reportB));
  let regressed = null;
  try {
    await run(process.execPath, [cliPath, 'compare', pathA, pathB, '--fail-on-regression']);
  } catch (error) {
    regressed = error;
  }
  assert.ok(regressed, 'cli compare --fail-on-regression must exit non-zero when task-a regresses');
  assert.match(String(regressed.stderr ?? regressed.message), /regress/i);
  const { stdout } = await run(process.execPath, [cliPath, 'compare', pathA, pathA, '--fail-on-regression']);
  assert.match(stdout, /run-a/);
});
