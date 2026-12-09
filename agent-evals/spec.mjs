import { isDeepStrictEqual } from 'node:util';

const graderTypes = new Set(['json-equals', 'state-equals', 'text', 'tool-call', 'model-rubric', 'human-rubric', 'adapter']);
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function check(condition, location, message) {
  if (!condition) throw new Error(`${location}: ${message}`);
}

function unique(entries, location) {
  check(new Set(entries.map(entry => entry.id)).size === entries.length, location, 'duplicate IDs');
}

export function validateSuite(suite) {
  check(object(suite) && suite.schemaVersion === 1, 'suite', 'schemaVersion must be 1');
  check(identifier.test(suite.id ?? ''), 'suite', 'invalid ID');
  check(['capability', 'regression'].includes(suite.kind), suite.id, 'kind must be capability or regression');
  check(Number.isInteger(suite.trials) && suite.trials >= 1 && suite.trials <= 100, suite.id, 'trials must be between 1 and 100');
  check(Array.isArray(suite.tasks) && suite.tasks.length > 0, suite.id, 'tasks are required');
  for (const [index, task] of suite.tasks.entries()) {
    const location = `${suite.id}.tasks[${index}]`;
    check(object(task) && identifier.test(task.id ?? ''), location, 'invalid task ID');
    check(typeof task.description === 'string' && task.description.trim(), location, 'description is required');
    check(identifier.test(task.adapter ?? '') && object(task.input), location, 'an adapter ID and input object are required');
    if (task.adapter === 'chat') {
      check(Array.isArray(task.input.messages) && task.input.messages.length > 0, location, 'chat input requires messages');
      check(task.input.messages.every(message => object(message) && ['system', 'user', 'assistant'].includes(message.role) && typeof message.content === 'string'), location, 'invalid chat message');
    }
    check(task.threshold === undefined || (typeof task.threshold === 'number' && task.threshold > 0 && task.threshold <= 1), location, 'threshold must be in (0, 1]');
    check(Array.isArray(task.graders) && task.graders.length > 0, location, 'graders are required');
    for (const grader of task.graders) {
      check(object(grader) && identifier.test(grader.id ?? '') && graderTypes.has(grader.type), location, 'invalid grader ID or type');
      const graderLocation = `${location}.${grader.id}`;
      check(grader.weight === undefined || (Number.isFinite(grader.weight) && (grader.weight > 0 || (grader.weight === 0 && grader.required === true))), graderLocation, 'weight must be positive, or zero for a required check');
      check(grader.required === undefined || typeof grader.required === 'boolean', graderLocation, 'required must be a boolean');
      if (grader.type === 'json-equals' || grader.type === 'state-equals') {
        check(Object.hasOwn(grader, 'expected'), graderLocation, 'expected value is required');
        check(grader.path === undefined || (Array.isArray(grader.path) && grader.path.every(key => typeof key === 'string')), graderLocation, 'path must be an array of string keys');
      }
      if (grader.type === 'text') {
        check(['equals', 'contains', 'excludes'].includes(grader.match) && typeof grader.expected === 'string' && grader.expected.length > 0,
          graderLocation, 'text requires a supported match and nonempty expected string');
      }
      if (grader.type === 'tool-call') check(typeof grader.name === 'string' && grader.name.length > 0, graderLocation, 'tool name is required');
      if (grader.type.endsWith('-rubric')) check(typeof grader.rubric === 'string' && grader.rubric.trim(), graderLocation, 'rubric is required');
    }
    check(task.graders.some(grader => (grader.weight ?? 1) > 0), location, 'at least one grader must have positive weight');
    unique(task.graders, location);
  }
  unique(suite.tasks, suite.id);
  return suite;
}

export function parseAnswer(text) {
  const answer = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(answer);
  try {
    return JSON.parse(fenced?.[1] ?? answer);
  } catch {
    return undefined;
  }
}

function lookup(value, path = []) {
  for (const key of path) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

export async function gradeTask(task, record, evaluate = {}) {
  const checks = [];
  for (const grader of task.graders) {
    let grade;
    switch (grader.type) {
      case 'json-equals':
        grade = Number(isDeepStrictEqual(lookup(parseAnswer(record.answer), grader.path), grader.expected));
        break;
      case 'state-equals':
        grade = Number(isDeepStrictEqual(lookup(record.outcome, grader.path), grader.expected));
        break;
      case 'text': {
        const answer = record.answer.trim();
        grade = Number(grader.match === 'equals' ? answer === grader.expected :
          answer.includes(grader.expected) === (grader.match === 'contains'));
        break;
      }
      case 'tool-call':
        grade = Number(record.transcript.some(event => event.type === 'tool' && event.name === grader.name &&
          (!Object.hasOwn(grader, 'arguments') || isDeepStrictEqual(event.arguments, grader.arguments))));
        break;
      default:
        grade = await evaluate[grader.type]?.(grader, task, record);
    }
    const score = typeof grade === 'number' ? grade : grade?.score ?? null;
    if (score !== null && (!Number.isFinite(score) || score < 0 || score > 1)) throw new Error(`Invalid score for ${grader.id}`);
    checks.push({ id: grader.id, type: grader.type, score, weight: grader.weight ?? 1,
      required: grader.required ?? false, ...(grade?.detail ? { detail: grade.detail } : {}) });
  }
  if (checks.some(check => check.score === null)) return { status: 'ungraded', score: null, checks };
  const score = checks.reduce((sum, check) => sum + check.score * check.weight, 0) / checks.reduce((sum, check) => sum + check.weight, 0);
  const passed = score + 1e-12 >= (task.threshold ?? 1) && checks.every(check => !check.required || check.score === 1);
  return { status: passed ? 'passed' : 'failed', score, checks };
}
