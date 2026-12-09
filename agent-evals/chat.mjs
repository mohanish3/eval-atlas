import { isDeepStrictEqual } from 'node:util';
import { parseAnswer } from './spec.mjs';

export function createChatClient({ baseUrl = 'http://127.0.0.1:8090/v1', apiKey, allowRemote = false, timeoutMs = 1_800_000 } = {}) {
  const base = new URL(baseUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('Use an HTTP(S) base URL without embedded credentials, query, or fragment');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (!local && (!allowRemote || base.protocol !== 'https:')) throw new Error('Remote HTTPS requires --allow-remote');
  const url = `${base.href.replace(/\/$/, '')}/chat/completions`;
  return async payload => {
    const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json', 'X-Source': 'eval-atlas', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify(payload) });
    if (!response.ok) throw new Error(`Model endpoint returned HTTP ${response.status}`);
    return { body: await response.json(), route: response.headers.get('x-bubble-route'), jobId: response.headers.get('x-bubble-job-id') };
  };
}

function fixtureResult(input, completed, name, args) {
  if (!input.tools?.some(tool => tool.function?.name === name)) return { error: 'unknown_tool' };
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { error: 'invalid_arguments' };
  const steps = input.fixtureSteps;
  if (!steps) return Object.hasOwn(input.fixtures ?? {}, name) ? structuredClone(input.fixtures[name]) : { error: 'missing_fixture' };
  const eligible = steps.filter(step => step.tool === name && isDeepStrictEqual(args, step.args) &&
    (step.after ?? []).every(id => completed.has(id)));
  const selected = eligible.find(step => !completed.has(step.id)) ?? eligible.findLast(step => step.repeat);
  if (!selected) return { error: 'unexpected_arguments_or_dependency_or_repeated_mutation' };
  completed.add(selected.id);
  return structuredClone(selected.result);
}

export function createChatAdapter(client) {
  return async (input, { model }) => {
    if (!model) throw new Error('chat adapter requires --model');
    const messages = input.messages;
    const transcript = messages.map(message => ({ type: 'input', message: structuredClone(message) }));
    const completed = new Set();
    const maxTurns = input.maxTurns ?? 1;
    const budget = input.settings?.max_tokens ?? 4096;
    if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 32 || !Number.isSafeInteger(budget) || budget < 1) {
      throw new Error('Invalid turn or completion budget');
    }
    const settings = Object.fromEntries(Object.entries(input.settings ?? {}).filter(([key]) =>
      ['temperature', 'top_p', 'reasoning_effort', 'chat_template_kwargs', 'thinking_budget'].includes(key)));
    let answer = '';
    let finishReason = null;
    let toolCalls = 0;
    let invalidCalls = 0;
    let consumedTokens = 0;
    let promptTokens = 0;
    let reasoningTokens = 0;
    try {
      for (let turn = 1; turn <= maxTurns && consumedTokens < budget; turn++) {
        const request = { temperature: 0, ...settings, model, messages, max_tokens: budget - consumedTokens,
          ...(input.tools?.length ? { tools: input.tools } : {}) };
        const result = await client(request);
        const { body, route, jobId } = result;
        const choice = body.choices?.[0];
        transcript.push({ type: 'completion', turn, model: body.model ?? null, route, jobId, response: body });
        if (!choice?.message) throw new Error('Model endpoint returned no completion message');
        if (route && route.split(';')[0] !== model.split('/').at(-1)) throw new Error('Router served a different model');
        const usage = body.usage;
        if (maxTurns > 1 && !Number.isInteger(usage?.completion_tokens)) throw new Error('Multi-turn adapter requires completion token usage');
        consumedTokens += usage?.completion_tokens ?? 0;
        promptTokens += usage?.prompt_tokens ?? 0;
        reasoningTokens += usage?.completion_tokens_details?.reasoning_tokens ?? 0;
        finishReason = choice.finish_reason;
        const calls = choice.message.tool_calls ?? [];
        if (!calls.length) {
          answer = choice.message.content ?? '';
          break;
        }
        messages.push({ role: 'assistant', content: choice.message.content ?? null, tool_calls: calls });
        for (const call of calls) {
          const name = call.function?.name;
          const args = parseAnswer(call.function?.arguments ?? '');
          const result = ++toolCalls > (input.maxToolCalls ?? 64)
            ? { error: 'call_budget_exceeded' } : fixtureResult(input, completed, name, args);
          if (Object.hasOwn(result ?? {}, 'error')) invalidCalls++;
          transcript.push({ type: 'tool', name, arguments: args ?? null, result });
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        }
      }
    } catch (error) {
      error.transcript = transcript;
      throw error;
    }
    return { answer, transcript, outcome: { completedSteps: [...completed].sort(), invalidCalls },
      metrics: { turns: transcript.filter(event => event.type === 'completion').length, tool_calls: toolCalls,
        finish_reason: finishReason, completion_tokens: consumedTokens, prompt_tokens: promptTokens, reasoning_tokens: reasoningTokens } };
  };
}
