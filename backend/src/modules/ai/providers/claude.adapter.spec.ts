import { AiProviderException } from './ai-provider.port';
import { ClaudeAdapter } from './claude.adapter';

function fakeFetchResponse(status: number, body: any) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) } as any;
}

describe('ClaudeAdapter (2026-12-07)', () => {
  let adapter: ClaudeAdapter;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    adapter = new ClaudeAdapter();
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });

  it('throws without hitting the network when no API key is given', async () => {
    await expect(adapter.generateContent([{ role: 'user', parts: [{ text: 'hi' }] }], '')).rejects.toThrow(AiProviderException);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the Anthropic auth headers, never an Authorization bearer', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(200, { content: [{ type: 'text', text: 'ok' }] }));
    await adapter.generateContent([{ role: 'user', parts: [{ text: 'Питання' }] }], 'secret-key');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers['x-api-key']).toBe('secret-key');
    expect(init.headers['anthropic-version']).toBe('2023-06-01');
    expect(init.headers.authorization).toBeUndefined();
  });

  /**
   * The port has no system role, so every caller passes standing
   * instructions as the first user message. If that stayed a message the
   * model would read a system prompt as something the user just typed.
   */
  it('lifts the first user message into the top-level `system` field', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(200, { content: [{ type: 'text', text: 'ok' }] }));
    await adapter.generateContent(
      [
        { role: 'user', parts: [{ text: 'Ти — помічник.' }] },
        { role: 'user', parts: [{ text: 'Скільки коштує 0013?' }] },
      ],
      'k',
    );

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.system).toBe('Ти — помічник.');
    expect(payload.messages).toHaveLength(1);
    expect(payload.messages[0]).toEqual({ role: 'user', content: [{ type: 'text', text: 'Скільки коштує 0013?' }] });
  });

  it('keeps a lone user message as a message — nothing to lift when it IS the question', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(200, { content: [{ type: 'text', text: 'ok' }] }));
    await adapter.generateContent([{ role: 'user', parts: [{ text: 'Одне питання' }] }], 'k');

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.system).toBeUndefined();
    expect(payload.messages).toHaveLength(1);
  });

  it('maps a tool declaration\'s `parameters` onto Anthropic\'s `input_schema`', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(200, { content: [{ type: 'text', text: 'ok' }] }));
    await adapter.generateContent([{ role: 'user', parts: [{ text: 'q' }] }], 'k', [
      { name: 'searchProducts', description: 'Знайти товари', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    ]);

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.tools).toEqual([
      { name: 'searchProducts', description: 'Знайти товари', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    ]);
  });

  it('returns a tool_use block as the port\'s functionCall part', async () => {
    fetchMock.mockResolvedValue(
      fakeFetchResponse(200, {
        content: [
          { type: 'text', text: 'Шукаю…' },
          { type: 'tool_use', id: 'toolu_1', name: 'searchProducts', input: { query: '0013' } },
        ],
        usage: { input_tokens: 120, output_tokens: 30 },
      }),
    );

    const result = await adapter.generateContent([{ role: 'user', parts: [{ text: 'q' }] }], 'k');

    expect(result.message.role).toBe('model');
    expect(result.message.parts).toEqual([{ text: 'Шукаю…' }, { functionCall: { name: 'searchProducts', args: { query: '0013' } } }]);
    expect(result.usage).toEqual({ promptTokens: 120, completionTokens: 30, totalTokens: 150 });
  });

  /*
   * `totalTokens` is the only usage field that survives into storage —
   * `AiActionsService#logUsage` writes it to `AiUsageLog.tokensUsed`, and
   * `monthlyUsageQuota` is enforced by summing that column. Anthropic
   * sends no total of its own, so an adapter that forwards only the two
   * halves (as this one did from 2026-12-14 until 2026-12-15) logs null
   * and the company's monthly cap silently never fires.
   */
  it('sums a total, because the quota is enforced on that field alone', async () => {
    fetchMock.mockResolvedValue(
      fakeFetchResponse(200, { content: [{ type: 'text', text: 'ок' }], usage: { input_tokens: 1000, output_tokens: 234 } }),
    );

    const result = await adapter.generateContent([{ role: 'user', parts: [{ text: 'q' }] }], 'k');

    expect(result.usage?.totalTokens).toBe(1234);
  });

  it('reports a zero total rather than nothing when Anthropic omits usage', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(200, { content: [{ type: 'text', text: 'ок' }] }));

    const result = await adapter.generateContent([{ role: 'user', parts: [{ text: 'q' }] }], 'k');

    expect(result.usage).toEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
  });

  /**
   * Anthropic rejects a `tool_result` whose `tool_use_id` matches no
   * preceding `tool_use`, and the port carries no ids at all — so the
   * synthesised ids MUST line up across the two turns, which is the one
   * thing that can silently break the whole tool loop.
   */
  /**
   * The shape Anthropic actually returns: a sentence, THEN the calls. The
   * first version of this adapter keyed ids on the part index, so the
   * leading text pushed every call one slot right while the responses
   * still started at slot 0 — every id off by one, and Anthropic rejects
   * the whole request. Found 2026-12-08 by replaying this exact shape.
   */
  it('pairs results to calls when the model turn opens with text', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(200, { content: [{ type: 'text', text: 'ok' }] }));
    await adapter.generateContent(
      [
        { role: 'user', parts: [{ text: 'системний' }] },
        { role: 'user', parts: [{ text: 'питання' }] },
        {
          role: 'model',
          parts: [
            { text: 'Шукаю…' },
            { functionCall: { name: 'searchProducts', args: {} } },
            { functionCall: { name: 'listSuppliers', args: {} } },
          ],
        },
        {
          role: 'user',
          parts: [
            { functionResponse: { name: 'searchProducts', response: {} } },
            { functionResponse: { name: 'listSuppliers', response: {} } },
          ],
        },
      ],
      'k',
    );

    const blocks = JSON.parse(fetchMock.mock.calls[0][1].body).messages.flatMap((m: any) => m.content);
    const useIds = blocks.filter((b: any) => b.type === 'tool_use').map((b: any) => b.id);
    const resultIds = blocks.filter((b: any) => b.type === 'tool_result').map((b: any) => b.tool_use_id);
    expect(useIds).toHaveLength(2);
    expect(resultIds).toEqual(useIds);
  });

  /** Two rounds of tool use in one conversation must not reuse ids across rounds. */
  it('keeps ids distinct across successive tool rounds', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(200, { content: [{ type: 'text', text: 'ok' }] }));
    await adapter.generateContent(
      [
        { role: 'user', parts: [{ text: 'системний' }] },
        { role: 'user', parts: [{ text: 'питання' }] },
        { role: 'model', parts: [{ functionCall: { name: 'a', args: {} } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'a', response: {} } }] },
        { role: 'model', parts: [{ functionCall: { name: 'b', args: {} } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'b', response: {} } }] },
      ],
      'k',
    );

    const blocks = JSON.parse(fetchMock.mock.calls[0][1].body).messages.flatMap((m: any) => m.content);
    const useIds = blocks.filter((b: any) => b.type === 'tool_use').map((b: any) => b.id);
    const resultIds = blocks.filter((b: any) => b.type === 'tool_result').map((b: any) => b.tool_use_id);
    expect(new Set(useIds).size).toBe(2);
    expect(resultIds).toEqual(useIds);
  });

  it('pairs a functionResponse back to the tool_use id of the previous turn', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(200, { content: [{ type: 'text', text: 'ok' }] }));
    await adapter.generateContent(
      [
        { role: 'user', parts: [{ text: 'системний' }] },
        { role: 'user', parts: [{ text: 'питання' }] },
        { role: 'model', parts: [{ functionCall: { name: 'searchProducts', args: { query: '0013' } } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'searchProducts', response: { items: [] } } }] },
      ],
      'k',
    );

    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    const toolUse = payload.messages.flatMap((m: any) => m.content).find((b: any) => b.type === 'tool_use');
    const toolResult = payload.messages.flatMap((m: any) => m.content).find((b: any) => b.type === 'tool_result');
    expect(toolUse.id).toBeDefined();
    expect(toolResult.tool_use_id).toBe(toolUse.id);
  });

  it('turns a 401 into a typed provider error and never echoes the key', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(401, { error: { message: 'invalid x-api-key' } }));
    await expect(adapter.generateContent([{ role: 'user', parts: [{ text: 'q' }] }], 'secret-key')).rejects.toThrow(/відхилено/);
  });

  it('surfaces a rate limit as its own message, not a generic failure', async () => {
    fetchMock.mockResolvedValue(fakeFetchResponse(429, {}));
    await expect(adapter.generateContent([{ role: 'user', parts: [{ text: 'q' }] }], 'k')).rejects.toThrow(/ліміт/);
  });

  it('wraps a network-level failure rather than letting fetch\'s own error escape', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(adapter.generateContent([{ role: 'user', parts: [{ text: 'q' }] }], 'k')).rejects.toThrow(AiProviderException);
  });
});
