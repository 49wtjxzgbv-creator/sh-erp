import { SourcingAssistantService } from './sourcing-assistant.service';

describe('SourcingAssistantService (2026-12-07 — "вший себе у вебзастосунок")', () => {
  let sourcingAppService: any;
  let adapter: any;
  let service: SourcingAssistantService;

  const identity = { userId: 'u1', companyId: 'c1', fullName: 'Іван', isAdmin: false } as any;

  beforeEach(() => {
    adapter = { generateContent: jest.fn() };
    sourcingAppService = {
      resolveAiAdapter: jest.fn().mockResolvedValue({ adapter, apiKey: 'test-key', contextText: '' }),
      search: jest.fn().mockResolvedValue({ items: [] }),
      getProductDetail: jest.fn(),
      getAssemblies: jest.fn().mockResolvedValue([]),
      getAssemblyProducts: jest.fn(),
      getSuppliers: jest.fn().mockResolvedValue({ items: [] }),
      getStatusOverview: jest.fn().mockResolvedValue({}),
    };
    service = new SourcingAssistantService(sourcingAppService);
  });

  it('rejects an empty question without spending an API call', async () => {
    await expect(service.ask(identity, '   ')).rejects.toThrow(/порожнє/);
    expect(adapter.generateContent).not.toHaveBeenCalled();
  });

  /**
   * A company with no AI key configured must get a named, actionable error —
   * otherwise the adapter throws on a blank key and the Mini App shows a
   * bare 500 that looks like the app is broken.
   */
  it('fails with ASSISTANT_NOT_CONFIGURED when the company has no AI key', async () => {
    sourcingAppService.resolveAiAdapter.mockResolvedValue({ adapter, apiKey: '', contextText: '' });
    await expect(service.ask(identity, 'Скільки коштує 0013?')).rejects.toMatchObject({ response: expect.objectContaining({ code: 'ASSISTANT_NOT_CONFIGURED' }) });
    expect(adapter.generateContent).not.toHaveBeenCalled();
  });

  it('returns the model\'s text straight through when it asks for no tools', async () => {
    adapter.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Коротка відповідь.' }] } });

    const result = await service.ask(identity, 'Привіт');

    expect(result).toEqual({ answer: 'Коротка відповідь.', usedTools: [] });
    expect(adapter.generateContent).toHaveBeenCalledTimes(1);
  });

  it('sends the standing instructions as the FIRST message and the question as the second', async () => {
    adapter.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'ok' }] } });

    await service.ask(identity, 'Скільки коштує 0013?');

    const [messages, apiKey, declarations] = adapter.generateContent.mock.calls[0];
    expect(messages[0].role).toBe('user');
    expect(messages[0].parts[0].text).toContain('помічник');
    expect(messages[1].parts[0].text).toBe('Скільки коштує 0013?');
    expect(apiKey).toBe('test-key');
    expect(declarations.map((d: any) => d.name)).toEqual([
      'searchProducts',
      'getProductDetails',
      'listAssemblies',
      'getAssemblyParts',
      'listSuppliers',
      'getOutreachStatus',
    ]);
  });

  it('runs a requested tool, feeds the result back, and reports which tool ran', async () => {
    sourcingAppService.search.mockResolvedValue({
      items: [{ id: 'p1', article: '0013', name: 'Laserteil', prices: [{ label: 'DE без ПДВ', value: 10 }], supplierCount: 2, weightKg: 1.5 }],
    });
    adapter.generateContent
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ functionCall: { name: 'searchProducts', args: { query: '0013' } } }] } })
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ text: 'Laserteil 0013 — 10 € без ПДВ.' }] } });

    const result = await service.ask(identity, 'Ціна 0013?');

    expect(sourcingAppService.search).toHaveBeenCalledWith(identity, '0013', undefined);
    expect(result).toEqual({ answer: 'Laserteil 0013 — 10 € без ПДВ.', usedTools: ['searchProducts'] });

    // The second call must carry the model's own turn plus the tool result,
    // in that order — Gemini's thinking models reject a functionResponse
    // whose matching call was dropped (see AiContentPart's own comment).
    const secondMessages = adapter.generateContent.mock.calls[1][0];
    expect(secondMessages[2].role).toBe('model');
    expect(secondMessages[2].parts[0].functionCall.name).toBe('searchProducts');
    expect(secondMessages[3].parts[0].functionResponse.name).toBe('searchProducts');
  });

  /**
   * Found in production (2026-12-08), not by review: DeepSeek rejected a
   * real question with "tool_call_ids did not have response messages:
   * call_2". Its adapter claims the ids of an assistant turn's calls on
   * the FIRST message carrying responses, so one-response-per-message
   * left every call after the first unanswered. The guard that matters is
   * that N results arrive as ONE message of N parts, in call order.
   */
  it('returns every tool result in a single message, in call order', async () => {
    adapter.generateContent
      .mockResolvedValueOnce({
        message: {
          role: 'model',
          parts: [
            { text: 'Дивлюсь…' },
            { functionCall: { name: 'searchProducts', args: { query: '0013' } } },
            { functionCall: { name: 'listSuppliers', args: {} } },
            { functionCall: { name: 'getOutreachStatus', args: {} } },
          ],
        },
      })
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ text: 'Готово.' }] } });

    await service.ask(identity, 'Дай зведення');

    const secondCall = adapter.generateContent.mock.calls[1][0];
    const responseMessages = secondCall.filter((m: any) => m.parts.some((p: any) => p.functionResponse));
    expect(responseMessages).toHaveLength(1);
    expect(responseMessages[0].parts.map((p: any) => p.functionResponse.name)).toEqual([
      'searchProducts',
      'listSuppliers',
      'getOutreachStatus',
    ]);
  });

  /** A broken tool must degrade into "I could not look that up", not a 500 for the whole question. */
  it('reports a failing tool back to the model instead of throwing', async () => {
    sourcingAppService.getStatusOverview.mockRejectedValue(new Error('db down'));
    adapter.generateContent
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ functionCall: { name: 'getOutreachStatus', args: {} } }] } })
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ text: 'Не вдалося отримати статуси.' }] } });

    const result = await service.ask(identity, 'Який статус?');

    expect(result.answer).toBe('Не вдалося отримати статуси.');
    expect(result.usedTools).toEqual([]);
    const toolResult = adapter.generateContent.mock.calls[1][0][3].parts[0].functionResponse.response;
    expect(toolResult).toEqual({ error: 'Не вдалося отримати ці дані.' });
  });

  it('tells the model when it asked for a tool that does not exist', async () => {
    adapter.generateContent
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ functionCall: { name: 'deleteEverything', args: {} } }] } })
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ text: 'Такого не вмію.' }] } });

    const result = await service.ask(identity, 'Видали все');

    expect(result.usedTools).toEqual([]);
    const toolResult = adapter.generateContent.mock.calls[1][0][3].parts[0].functionResponse.response;
    expect(toolResult).toEqual({ error: 'Невідомий інструмент deleteEverything' });
  });

  /** Each round is a paid API call — a model stuck in a tool loop must stop, not bill forever. */
  it('stops after MAX_TOOL_ROUNDS and says so rather than looping', async () => {
    adapter.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ functionCall: { name: 'listAssemblies', args: {} } }] } });

    const result = await service.ask(identity, 'Перелічи все');

    expect(adapter.generateContent).toHaveBeenCalledTimes(5);
    expect(result.answer).toMatch(/Забагато кроків/);
  });

  it('puts the company blurb into the instructions when one is configured', async () => {
    sourcingAppService.resolveAiAdapter.mockResolvedValue({ adapter, apiKey: 'k', contextText: 'Виробляємо конвеєри.' });
    adapter.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'ok' }] } });

    await service.ask(identity, 'Хто ми?');

    expect(adapter.generateContent.mock.calls[0][0][0].parts[0].text).toContain('Виробляємо конвеєри.');
  });

  it('never claims an answer it did not get — an empty reply becomes an explicit failure line', async () => {
    adapter.generateContent.mockResolvedValue({ message: { role: 'model', parts: [] } });

    const result = await service.ask(identity, 'Питання');

    expect(result.answer).toBe('Не вдалося сформувати відповідь.');
  });
});
