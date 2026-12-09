// Pure comparison logic for the agent-evals `compare` subcommand.
// Compares two Eval Atlas report JSONs (the object shape written by
// harness.mjs runSuite: { runId, suiteId, model, summary, trials[] }) without
// touching the CLI argument parser, so it is unit-testable on its own.
//
// Rollups are recomputed from the raw trials using the same eligibility rules
// as summarize(): a task counts toward passAtK/passAllK only when all of its
// trials are graded (passed or failed). Fully ungraded/error tasks never count
// as regressions or improvements; they are reported with their raw status.
//
// This module is self-contained (no external imports) so it can be loaded
// from both ESM (import) and CJS (require via eval) contexts.

// Inline probability function from harness.mjs
function probability(count, total, k) {
  let result = 1;
  for (let index = 0; index < k; index++) result *= Math.max(0, count - index) / (total - index);
  return result;
}

// Inline summarize function from harness.mjs
function summarize(results, k) {
  if (!Number.isInteger(k) || k < 1) throw new Error('k must be a positive integer');
  const tasks = new Map();
  for (const row of results) {
    if (!tasks.has(row.taskId)) tasks.set(row.taskId, []);
    tasks.get(row.taskId).push(row);
  }
  const eligible = [];
  for (const trials of tasks.values()) {
    const evaluated = trials.filter(row => row.status === 'passed' || row.status === 'failed');
    if (evaluated.length !== trials.length || evaluated.length < k) continue;
    const passed = evaluated.filter(row => row.status === 'passed').length;
    eligible.push({ any: 1 - probability(evaluated.length - passed, evaluated.length, k),
      all: probability(passed, evaluated.length, k) });
  }
  const mean = (rows, value) => rows.length ? rows.reduce((sum, row) => sum + value(row), 0) / rows.length : null;
  return { k, tasks: tasks.size, eligibleTasks: eligible.length, trials: results.length,
    passed: results.filter(row => row.status === 'passed').length,
    failed: results.filter(row => row.status === 'failed').length,
    ungraded: results.filter(row => row.status === 'ungraded').length,
    errors: results.filter(row => row.status === 'error').length,
    meanScore: mean(results.filter(row => typeof row.score === 'number'), row => row.score),
    passAtK: mean(eligible, row => row.any), passAllK: mean(eligible, row => row.all) };
}

const GRADED = new Set(['passed', 'failed']);

function validateReport(report, label) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error(`${label}: expected a report JSON object`);
  if (!Array.isArray(report.trials)) throw new Error(`${label}: report is missing the trials array`);
  return report;
}

// Aggregate trials into per-task facts: whether the task passed in any trial
// and in all graded trials, matching summarize()'s pass@k / passAllK idea at
// the per-task level.
function taskFacts(trials) {
  const tasks = new Map();
  for (const row of trials) {
    const id = row?.taskId;
    if (typeof id !== 'string' || !id) throw new Error('compare: trial row is missing a string taskId');
    if (!tasks.has(id)) tasks.set(id, []);
    tasks.get(id).push(row);
  }
  const facts = new Map();
  for (const [taskId, rows] of tasks) {
    const graded = rows.filter(row => GRADED.has(row.status));
    const anyPassed = graded.some(row => row.status === 'passed');
    facts.set(taskId, { graded, gradedCount: graded.length, anyPassed, allPassed: graded.length > 0 && graded.every(row => row.status === 'passed') });
  }
  return facts;
}

function rollups(trials, k) {
  try {
    const summary = summarize(trials, k);
    return { meanScore: summary.meanScore, passAtK: summary.passAtK, passAllK: summary.passAllK, eligibleTasks: summary.eligibleTasks, tasks: summary.tasks };
  } catch {
    return { meanScore: null, passAtK: null, passAllK: null, eligibleTasks: 0, tasks: 0 };
  }
}

function pickK(report) {
  const k = report.summary?.k;
  return Number.isInteger(k) && k >= 1 ? k : 1;
}

function delta(b, a) {
  if (typeof b !== 'number' || typeof a !== 'number') return null;
  return b - a;
}

// Compare two reports. Returns machine-readable JSON-safe data:
// { a, b, tasks[], regressions[], deltas{meanScore,passAtK,passAllK} }.
export function compareReports(reportA, reportB) {
  const a = validateReport(reportA, 'report A');
  const b = validateReport(reportB, 'report B');
  const kA = pickK(a);
  const kB = pickK(b);
  const factsA = taskFacts(a.trials);
  const factsB = taskFacts(b.trials);
  const taskIds = [...new Set([...factsA.keys(), ...factsB.keys()])].sort();

  const tasks = [];
  for (const taskId of taskIds) {
    const inA = factsA.has(taskId);
    const inB = factsB.has(taskId);
    const fa = factsA.get(taskId);
    const fb = factsB.get(taskId);
    let transition;
    if (!inA || !inB) {
      transition = 'missing';
    } else if (!fa.graded.length || !fb.graded.length) {
      transition = 'unchanged'; // no graded evidence on either side; never a behavior change
    } else if (!fa.anyPassed && fb.anyPassed) {
      transition = 'improved';
    } else if (fa.anyPassed && !fb.anyPassed) {
      transition = 'regressed';
    } else {
      transition = 'unchanged';
    }
    tasks.push({ taskId, inA, inB, transition,
      regression: transition === 'regressed',
      aStatus: fa ? (fa.anyPassed ? 'passed' : 'failed') : null,
      bStatus: fb ? (fb.anyPassed ? 'passed' : 'failed') : null });
  }

  const rollA = rollups(a.trials, kA);
  const rollB = rollups(b.trials, kB);
  const meta = report => ({ runId: report.runId ?? null, suiteId: report.suiteId ?? null, model: report.model ?? null,
    trials: report.trials.length, k: pickK(report), eligibleTasks: report.summary?.eligibleTasks ?? null,
    meanScore: report.summary?.meanScore ?? null, passAtK: report.summary?.passAtK ?? null, passAllK: report.summary?.passAllK ?? null });

  return {
    a: meta(a),
    b: meta(b),
    tasks,
    regressions: tasks.filter(row => row.regression),
    deltas: { meanScore: delta(rollB.meanScore, rollA.meanScore), passAtK: delta(rollB.passAtK, rollA.passAtK), passAllK: delta(rollB.passAllK, rollA.passAllK) },
  };
}

// Render a comparison as readable stdout text (the --out JSON is written separately).
export function formatComparison(comparison) {
  const { a, b } = comparison;
  const lines = [];
  lines.push('Eval Atlas run comparison');
  lines.push(`  A: suite=${a.suiteId} model=${a.model} runId=${a.runId} trials=${a.trials} k=${a.k} eligibleTasks=${a.eligibleTasks}`);
  lines.push(`  B: suite=${b.suiteId} model=${b.model} runId=${b.runId} trials=${b.trials} k=${b.k} eligibleTasks=${b.eligibleTasks}`);
  const fmt = value => typeof value === 'number' ? value.toFixed(4) : String(value);
  const { deltas } = comparison;
  lines.push(`  deltas (B - A): meanScore ${fmt(deltas.meanScore)}, passAtK ${fmt(deltas.passAtK)}, passAllK ${fmt(deltas.passAllK)}`);
  lines.push('  per-task transitions:');
  for (const row of comparison.tasks) {
    lines.push(`    ${row.taskId}: ${row.transition}${row.inA ? '' : ' (absent in A)'}${row.inB ? '' : ' (absent in B)'}`);
  }
  const improved = comparison.tasks.filter(row => row.transition === 'improved').length;
  const regressed = comparison.regressions.length;
  const missing = comparison.tasks.filter(row => row.transition === 'missing').length;
  const unchanged = comparison.tasks.filter(row => row.transition === 'unchanged').length;
  lines.push(`  summary: ${improved} improved, ${regressed} regressed, ${missing} missing, ${unchanged} unchanged`);
  return `${lines.join('\n')}\n`;
}