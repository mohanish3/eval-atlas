// backend/src/evals/__tests__/localAdapter.test.ts
// Regression tests: the local adapter must surface HTTP 4xx/5xx as a thrown
// runtime error instead of silently resolving an empty output (which would be
// scored wrong_answer and never retried).
import { localAdapter } from '../adapters/local.js';
import type { EvalRequest } from '../adapters/types.js';

const req: EvalRequest = {
  systemPrompt: 'You are a helpful assistant.',
  question: 'What is 2+2?',
  maxTokens: 256,
};

function jsonResponse(status: number, payload: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  } as unknown as Response;
}

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('localAdapter — HTTP error handling', () => {
  test('non-2xx (500) rejects with a runtime error instead of resolving empty output', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(500, { error: 'model overloaded' }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(localAdapter('local-model', req)).rejects.toThrow(/HTTP 500/);
  });

  test('non-2xx (404) rejects with the status in the error message', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(404, { error: 'model not found' }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(localAdapter('bad-model', req)).rejects.toThrow(/HTTP 404/);
  });

  test('200 response still resolves rawOutput and tokensUsed', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      jsonResponse(200, {
        choices: [{ message: { content: '4' } }],
        usage: { total_tokens: 42 },
      }),
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await localAdapter('local-model', req);
    expect(res.rawOutput).toBe('4');
    expect(res.tokensUsed).toBe(42);
    expect(typeof res.latencyMs).toBe('number');
  });
});
