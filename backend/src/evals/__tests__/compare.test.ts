// backend/src/evals/__tests__/compare.test.ts
// RED tests for the approved `compare` subcommand of the agent-evals CLI.
// The feature lives in agent-evals/compare.mjs (pure logic) plus a compare
// branch in agent-evals/cli.mjs. Neither exists yet, so every test below must
// fail by assertion against the current implementation.
import { createRequire } from 'module';
import { existsSync } from 'fs';
import { execFile } from 'child_process';
import { mkdtemp, readFile, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';

const run = promisify(execFile);
const agentEvalsDir = join(__dirname, '..', '..', '..', '..', 'agent-evals');
const cliPath = join(agentEvalsDir, 'cli.mjs');

// Load compare.mjs at runtime. While the feature is unimplemented, the tests
// must fail on a plain assertion (file missing / export missing), never on a
// module-resolution error.
const comparePath = join(agentEvalsDir, 'compare.mjs');
const loadCompare = () => {
  const missing = () => { throw new Error('compare subcommand not implemented: agent-evals/compare.mjs does not exist yet'); };
  if (!existsSync(comparePath)) missing();
  let mod;
  try {
    mod = createRequire(__filename)(comparePath);
  } catch {
    missing();
  }
  expect(typeof mod.compareReports).toBe('function');
  return mod.compareReports as (a: unknown, b: unknown) => any;
};

const trial = (taskId: string, n: number, status: string, score: number | null) =>
  ({ runId: 'r', suiteId: 's', taskId, trial: n, model: 'm', status, score });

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

describe('compareReports — pure comparison logic (agent-evals/compare.mjs)', () => {
  test('classifies per-task transitions across both, improved, regressed and missing tasks', () => {
    const compareReports = loadCompare();
    const comparison = compareReports(reportA, reportB);
    const byTask = Object.fromEntries(comparison.tasks.map((row: any) => [row.taskId, row]));
    expect(byTask['task-a'].transition).toBe('regressed'); // passed in A, failed in B
    expect(byTask['task-b'].transition).toBe('improved'); // failed in A, passed in B
    expect(byTask['task-c'].transition).toBe('missing'); // present in A, absent in B
    expect(byTask['task-d'].transition).toBe('missing'); // absent in A, present in B
    expect(byTask['task-d'].inA).toBe(false);
    expect(byTask['task-d'].inB).toBe(true);
    expect(comparison.regressions).toHaveLength(1);
    expect(comparison.regressions.map((row: any) => row.taskId)).toEqual(['task-a']);
  });

  test('ungraded tasks never count as regressions or improvements', () => {
    const compareReports = loadCompare();
    const comparison = compareReports(reportA, reportA);
    const byTask = Object.fromEntries(comparison.tasks.map((row: any) => [row.taskId, row]));
    expect(byTask['task-c'].transition).toBe('unchanged'); // ungraded in both
    expect(byTask['task-c'].regression).toBe(false);
    expect(byTask['task-a'].transition).toBe('unchanged');
    expect(byTask['task-b'].transition).toBe('unchanged');
    expect(comparison.regressions).toHaveLength(0);
  });

  test('self-comparison yields zero deltas and no regressions', () => {
    const compareReports = loadCompare();
    const comparison = compareReports(reportA, reportA);
    expect(comparison.deltas).toEqual({ meanScore: 0, passAtK: 0, passAllK: 0 });
    expect(comparison.regressions).toHaveLength(0);
    expect(comparison.a.runId).toBe(comparison.b.runId);
    expect(comparison.a.model).toBe(comparison.b.model);
  });

  test('rollup deltas follow B minus A and ungraded tasks stay out of the rollups', () => {
    const compareReports = loadCompare();
    const comparison = compareReports(reportA, reportB);
    // A eligible: task-a any=1 all=1, task-b any=0 all=0 -> passAtK 0.5, passAllK 0.5
    // B eligible: task-a any=0 all=0, task-b any=1 all=1 -> passAtK 0.5, passAllK 0.5
    // task-c and task-d are fully ungraded wherever they appear, so they are excluded.
    expect(comparison.deltas.passAtK).toBe(0);
    expect(comparison.deltas.passAllK).toBe(0);
    expect(comparison.deltas.meanScore).toBe(0);
    expect(comparison.a.eligibleTasks).toBe(2);
    expect(comparison.b.eligibleTasks).toBe(1);
    expect(Object.keys(comparison.deltas).sort()).toEqual(['meanScore', 'passAllK', 'passAtK']);
  });

  test('null rollups (no eligible tasks) produce null deltas, not NaN', () => {
    const compareReports = loadCompare();
    const partial = { runId: 'r', suiteId: 's', model: 'm', summary: {}, trials: [trial('task-a', 1, 'ungraded', null)] };
    const comparison = compareReports(partial, partial);
    expect(comparison.deltas.meanScore).toBeNull();
    expect(comparison.deltas.passAtK).toBeNull();
    expect(comparison.deltas.passAllK).toBeNull();
  });
});

describe('agent-evals CLI — compare subcommand', () => {
  let dir: string;
  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'eval-atlas-compare-')); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  test('prints a readable report, writes --out JSON, and exits 0 on improvements-only', async () => {
    if (!existsSync(cliPath)) throw new Error('compare subcommand not implemented: agent-evals/cli.mjs does not exist yet');
    loadCompare(); // fail fast (by assertion) while the module is missing
    const improvedA = { ...reportA, trials: reportA.trials.map(row => row.taskId === 'task-a'
      ? { ...row, status: 'failed', score: 0 } : row) };
    const improvedB = { ...reportB, trials: reportB.trials.filter(row => row.taskId !== 'task-d') };
    const pathA = join(dir, 'a.json');
    const pathB = join(dir, 'b.json');
    const outPath = join(dir, 'out.json');
    await writeFile(pathA, JSON.stringify(improvedA));
    await writeFile(pathB, JSON.stringify(improvedB));
    const { stdout } = await run(process.execPath, [cliPath, 'compare', pathA, pathB, '--out', outPath]);
    expect(stdout).toMatch(/suite-1/);
    expect(stdout).toMatch(/model-a/);
    expect(stdout).toMatch(/model-b/);
    expect(stdout).toMatch(/improved/i);
    const written = JSON.parse(await readFile(outPath, 'utf8'));
    expect(written.regressions).toHaveLength(0);
    expect(written.tasks).toHaveLength(3);
  });

  test('exits non-zero only when a task regresses, and exit 0 for identical reports', async () => {
    if (!existsSync(cliPath)) throw new Error('compare subcommand not implemented: agent-evals/cli.mjs does not exist yet');
    loadCompare(); // fail fast (by assertion) while the module is missing
    const pathA = join(dir, 'a2.json');
    const pathB = join(dir, 'b2.json');
    await writeFile(pathA, JSON.stringify(reportA));
    await writeFile(pathB, JSON.stringify(reportB));
    let regressed: Error | null = null;
    try {
      await run(process.execPath, [cliPath, 'compare', pathA, pathB, '--fail-on-regression']);
    } catch (error) {
      regressed = error as Error;
    }
    expect(regressed).not.toBeNull(); // must exit non-zero when task-a regresses
    expect(`${regressed?.message ?? ''}${(regressed as any)?.stderr ?? ''}`).toMatch(/regress/i);
    const { stdout } = await run(process.execPath, [cliPath, 'compare', pathA, pathA, '--fail-on-regression']);
    expect(stdout).toMatch(/run-a/);
  });
});
