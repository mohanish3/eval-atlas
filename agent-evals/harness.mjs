import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { gradeTask, validateSuite } from './spec.mjs';

export async function runSuite(suite, options) {
  validateSuite(suite);
  const tasks = suite.tasks.filter(task => !options.task || task.id === options.task);
  if (!tasks.length) throw new Error(`Unknown task: ${options.task}`);
  const attempts = options.trials ?? suite.trials;
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 100) throw new Error('trials must be between 1 and 100');
  const runId = randomUUID();
  const results = [];
  for (const task of tasks) {
    const adapter = options.adapterOverride ?? options.adapters[task.adapter];
    if (typeof adapter !== 'function') throw new Error(`Adapter not configured: ${task.adapter}`);
    for (let trial = 1; trial <= attempts; trial++) {
      const example = { runId, suiteId: suite.id, taskId: task.id, trial, model: options.model ?? null };
      const scratch = await mkdtemp(join(tmpdir(), 'eval-atlas-'));
      const started = performance.now();
      try {
        const output = await adapter(structuredClone(task.input), { ...example, scratch });
        if (typeof output?.answer !== 'string' || !Array.isArray(output.transcript)) throw new Error('Adapter output requires answer and transcript');
        const evidence = { ...example, answer: output.answer, transcript: output.transcript,
          outcome: output.outcome ?? null, metrics: { latency_ms: Math.round(performance.now() - started), ...output.metrics } };
        try {
          results.push({ ...evidence, ...await gradeTask(task, evidence, options.graders) });
        } catch (error) {
          results.push({ ...evidence, status: 'error', score: null, stage: 'grading', error: String(error.message ?? error) });
        }
      } catch (error) {
        results.push({ ...example, status: 'error', score: null, stage: 'adapter', error: String(error.message ?? error),
          transcript: error.transcript ?? [], metrics: { latency_ms: Math.round(performance.now() - started) } });
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
      await options.onTrial?.(results.at(-1));
    }
  }
  return { runId, suiteId: suite.id, model: options.model ?? null, summary: summarize(results, options.k ?? 1), trials: results };
}

function probability(count, total, k) {
  let result = 1;
  for (let index = 0; index < k; index++) result *= Math.max(0, count - index) / (total - index);
  return result;
}

export function summarize(results, k) {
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
