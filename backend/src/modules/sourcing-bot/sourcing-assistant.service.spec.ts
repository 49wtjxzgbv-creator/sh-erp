import { SourcingAssistantService , MAX_TOOL_ROUNDS } from './sourcing-assistant.service';

describe('SourcingAssistantService (2026-12-07 — "вший себе у вебзастосунок")', () => {
  let sourcingAppService: any;
  let businessTools: any;
  let fileTools: any;
  let adapter: any;
  let service: SourcingAssistantService;

  // `permissions` empty on purpose: these suites assert the CATALOGUE
  // tools, and an identity holding none of the business keys sees none of
  // the business tools — which is exactly the pre-2026-12-15 toolbox.
  const identity = { userId: 'u1', companyId: 'c1', fullName: 'Іван', isAdmin: false, permissions: new Set<string>() } as any;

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
    businessTools = {
      listOrders: jest.fn(),
      getOrder: jest.fn(),
      getOrderShortages: jest.fn(),
      listPurchaseOrders: jest.fn(),
      getProductionStatus: jest.fn(),
      getOrderMoney: jest.fn(),
    } as any;
    fileTools = { getFiles: jest.fn() } as any;
    service = new SourcingAssistantService(sourcingAppService, businessTools, fileTools);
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

    expect(result).toEqual({ answer: 'Коротка відповідь.', usedTools: [], files: [] });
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
    expect(result).toEqual({ answer: 'Laserteil 0013 — 10 € без ПДВ.', usedTools: ['searchProducts'], files: [] });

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

    // Asserted against the constant, not a copy of its value: when the
    // cap moved 5 → 12 (2026-12-15) this test failed for no reason other
    // than the number being written down twice.
    expect(adapter.generateContent).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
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

/**
 * "в боті телеграм я задаю питання які короба в нас є та яка наявність
 * кожного з них на складі а він не знає" (2026-12-14).
 *
 * Two separate causes, both reproduced here: the search tool was throwing
 * away the `stockQty` it already received, and the conversation had no
 * memory at all, so no follow-up could ever resolve.
 */
describe('SourcingAssistantService — stock, shop-floor names and conversation memory', () => {
  let sourcingAppService: any;
  let businessTools: any;
  let fileTools: any;
  let adapter: any;
  let service: SourcingAssistantService;

  // `permissions` empty on purpose: these suites assert the CATALOGUE
  // tools, and an identity holding none of the business keys sees none of
  // the business tools — which is exactly the pre-2026-12-15 toolbox.
  const identity = { userId: 'u1', companyId: 'c1', fullName: 'Іван', isAdmin: false, permissions: new Set<string>() } as any;

  /** One tool call, then a plain-text answer — the shape every real exchange has. A call arrives as a `functionCall` part, not a separate array. */
  function respondWithToolThenText(toolName: string, args: Record<string, unknown> = {}) {
    adapter.generateContent
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ functionCall: { name: toolName, args } }] } })
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ text: 'ок' }] } });
  }

  beforeEach(() => {
    adapter = { generateContent: jest.fn() };
    sourcingAppService = {
      resolveAiAdapter: jest.fn().mockResolvedValue({ adapter, apiKey: 'test-key', contextText: '' }),
      search: jest.fn().mockResolvedValue({
        items: [
          {
            id: 'p1',
            article: '281655',
            name: 'U-Blech; 3x98x173x3661 für Förderband',
            nameUk: 'U-подібний лист',
            aliases: 'короб',
            purpose: 'бокова стінка конвеєра',
            prices: [{ label: 'наша', value: 12 }],
            supplierCount: 1,
            stockQty: 600,
            unit: 'шт',
            weightKg: 9,
          },
        ],
      }),
      getProductDetail: jest.fn().mockResolvedValue({
        article: '281655',
        name: 'U-Blech',
        nameUk: 'U-подібний лист',
        aliases: 'короб',
        purpose: 'бокова стінка конвеєра',
        stockQty: 600,
        reservedQty: 40,
        unit: 'шт',
        prices: [],
        realSuppliers: [],
        candidateSuppliers: [],
        usedInAssemblies: [],
        note: null,
      }),
      getAssemblies: jest.fn().mockResolvedValue([]),
      getAssemblyProducts: jest.fn(),
      getSuppliers: jest.fn().mockResolvedValue({ items: [] }),
      getStatusOverview: jest.fn().mockResolvedValue({}),
    };
    businessTools = {
      listOrders: jest.fn(),
      getOrder: jest.fn(),
      getOrderShortages: jest.fn(),
      listPurchaseOrders: jest.fn(),
      getProductionStatus: jest.fn(),
      getOrderMoney: jest.fn(),
    } as any;
    fileTools = { getFiles: jest.fn() } as any;
    service = new SourcingAssistantService(sourcingAppService, businessTools, fileTools);
  });

  /** The row already carried the number; the tool dropped it on the floor. */
  it('hands the model the stock quantity it already had, instead of discarding it', async () => {
    respondWithToolThenText('searchProducts', { query: 'короб' });

    await service.ask(identity, 'які короба в нас є та скільки на складі');

    const toolResult = adapter.generateContent.mock.calls[1][0].at(-1);
    const payload = JSON.stringify(toolResult);
    expect(payload).toContain('600');
    expect(payload).toContain('stockQty');
  });

  it('passes the shop-floor names through, so the model can confirm it found the right thing', async () => {
    respondWithToolThenText('searchProducts', { query: 'короб' });

    await service.ask(identity, 'які короба в нас є');

    const payload = JSON.stringify(adapter.generateContent.mock.calls[1][0].at(-1));
    expect(payload).toContain('короб');
    expect(payload).toContain('бокова стінка конвеєра');
  });

  it('reports what is reserved as well as what is physically there', async () => {
    respondWithToolThenText('getProductDetails', { productId: 'p1' });

    await service.ask(identity, 'скільки 281655 доступно');

    const payload = JSON.stringify(adapter.generateContent.mock.calls[1][0].at(-1));
    expect(payload).toContain('reservedQty');
    expect(payload).toContain('40');
  });

  it('tells the model what the stock fields mean, so 0 is read as "немає" and not as missing data', async () => {
    adapter.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'ок' }] } });

    await service.ask(identity, 'питання');

    const systemPrompt = adapter.generateContent.mock.calls[0][0][0].parts[0].text;
    expect(systemPrompt).toContain('stockQty');
    expect(systemPrompt).toContain('reservedQty');
    expect(systemPrompt).toContain('короб');
  });

  describe('conversation memory', () => {
    beforeEach(() => {
      adapter.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'ок' }] } });
    });

    it('replays earlier turns so a follow-up has something to resolve against', async () => {
      await service.ask(identity, 'а скільки з них 4191?', [
        { role: 'user', text: 'які короба в нас є' },
        { role: 'assistant', text: 'Сім позицій U-Blech.' },
      ]);

      const sent = adapter.generateContent.mock.calls[0][0];
      // system prompt, then both prior turns in order, then the new question
      expect(sent).toHaveLength(4);
      expect(sent[1]).toEqual({ role: 'user', parts: [{ text: 'які короба в нас є' }] });
      expect(sent[2]).toEqual({ role: 'model', parts: [{ text: 'Сім позицій U-Blech.' }] });
      expect(sent[3].parts[0].text).toBe('а скільки з них 4191?');
    });

    /** Gemini rejects a message with no content — one stray empty bubble would fail the whole answer. */
    it('drops blank turns rather than sending empty messages', async () => {
      await service.ask(identity, 'питання', [
        { role: 'user', text: '   ' },
        { role: 'assistant', text: 'реальна відповідь' },
      ]);

      const sent = adapter.generateContent.mock.calls[0][0];
      expect(sent).toHaveLength(3);
      expect(sent[1]).toEqual({ role: 'model', parts: [{ text: 'реальна відповідь' }] });
    });

    it('still works with no history at all — the first message of a chat', async () => {
      await service.ask(identity, 'перше питання');

      expect(adapter.generateContent.mock.calls[0][0]).toHaveLength(2);
    });
  });
});

/**
 * Seen on production, 2026-12-14 18:51 UTC: the model called
 * getProductDetails with "281655" — the article, which is what a human
 * says — and Prisma died with "Error creating UUID, invalid length:
 * expected 32, found 6". The tool returned an error and the user got a
 * shrug. Demanding an opaque id was the tool's problem, not the model's.
 */
describe('SourcingAssistantService — an article is a valid way to name a thing', () => {
  let sourcingAppService: any;
  let businessTools: any;
  let fileTools: any;
  let adapter: any;
  let service: SourcingAssistantService;

  // `permissions` empty on purpose: these suites assert the CATALOGUE
  // tools, and an identity holding none of the business keys sees none of
  // the business tools — which is exactly the pre-2026-12-15 toolbox.
  const identity = { userId: 'u1', companyId: 'c1', fullName: 'Іван', isAdmin: false, permissions: new Set<string>() } as any;
  const UUID = '2c1a15d7-ec6b-477f-91d6-b7f15e8cfd8d';

  function callTool(toolName: string, args: Record<string, unknown>) {
    adapter.generateContent
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ functionCall: { name: toolName, args } }] } })
      .mockResolvedValueOnce({ message: { role: 'model', parts: [{ text: 'ок' }] } });
  }

  beforeEach(() => {
    adapter = { generateContent: jest.fn() };
    sourcingAppService = {
      resolveAiAdapter: jest.fn().mockResolvedValue({ adapter, apiKey: 'test-key', contextText: '' }),
      search: jest.fn().mockResolvedValue({ items: [{ id: UUID, article: '281655', name: 'U-Blech', prices: [], supplierCount: 0, stockQty: 600 }] }),
      getProductDetail: jest.fn().mockResolvedValue({ article: '281655', name: 'U-Blech', prices: [], realSuppliers: [], candidateSuppliers: [], usedInAssemblies: [], stockQty: 600, reservedQty: 0 }),
      getAssemblies: jest.fn().mockResolvedValue([{ id: 'asm-uuid', article: '437146', name: 'Grundgestell/SWT', componentCount: 12 }]),
      getAssemblyProducts: jest.fn().mockResolvedValue({ total: 0, items: [] }),
      getSuppliers: jest.fn().mockResolvedValue({ items: [] }),
      getStatusOverview: jest.fn().mockResolvedValue({}),
    };
    businessTools = {
      listOrders: jest.fn(),
      getOrder: jest.fn(),
      getOrderShortages: jest.fn(),
      listPurchaseOrders: jest.fn(),
      getProductionStatus: jest.fn(),
      getOrderMoney: jest.fn(),
    } as any;
    fileTools = { getFiles: jest.fn() } as any;
    service = new SourcingAssistantService(sourcingAppService, businessTools, fileTools);
  });

  it('resolves an article to the real id before querying, instead of handing Prisma a 6-character "uuid"', async () => {
    callTool('getProductDetails', { productId: '281655' });

    await service.ask(identity, 'скільки 281655 на складі');

    expect(sourcingAppService.search).toHaveBeenCalledWith(identity, '281655', undefined);
    expect(sourcingAppService.getProductDetail).toHaveBeenCalledWith(identity, UUID);
  });

  it('passes a real uuid straight through without a lookup', async () => {
    callTool('getProductDetails', { productId: UUID });

    await service.ask(identity, 'деталі');

    expect(sourcingAppService.search).not.toHaveBeenCalled();
    expect(sourcingAppService.getProductDetail).toHaveBeenCalledWith(identity, UUID);
  });

  it('says plainly that nothing matched rather than failing the query', async () => {
    sourcingAppService.search.mockResolvedValue({ items: [] });
    callTool('getProductDetails', { productId: 'НЕМАЄ-ТАКОГО' });

    await service.ask(identity, 'деталі');

    expect(sourcingAppService.getProductDetail).not.toHaveBeenCalled();
    const payload = JSON.stringify(adapter.generateContent.mock.calls[1][0].at(-1));
    expect(payload).toContain('не знайдено');
  });

  it('resolves an assembly by its article too', async () => {
    callTool('getAssemblyParts', { assemblyId: '437146' });

    await service.ask(identity, 'з чого складається 437146');

    expect(sourcingAppService.getAssemblyProducts).toHaveBeenCalledWith(identity, 'asm-uuid', undefined, 0, undefined);
  });
});

/**
 * Permission filtering at the DECLARATION level (2026-12-15).
 *
 * The tools enforce their own keys too, so this is not the security
 * boundary — it is what keeps the conversation honest. A model told that
 * `getOrderMoney` exists will offer to check the money and only then
 * discover it may not, which reads to the user as a broken promise. A
 * model never told about it simply answers what it can.
 */
describe('SourcingAssistantService — which tools each person is shown', () => {
  let adapter: any;
  let sourcingAppService: any;
  let businessTools: any;
  let fileTools: any;
  let service: SourcingAssistantService;

  const identityWith = (...permissions: string[]) =>
    ({ userId: 'u1', companyId: 'c1', fullName: 'Іван', isAdmin: false, permissions: new Set(permissions) }) as any;

  /** The names offered to the model on the first (and here, only) round. */
  const declaredNames = () => (adapter.generateContent.mock.calls[0][2] ?? []).map((d: any) => d.name);

  beforeEach(() => {
    adapter = { generateContent: jest.fn().mockResolvedValue({ message: { role: 'model', parts: [{ text: 'ок' }] } }) };
    sourcingAppService = {
      resolveAiAdapter: jest.fn().mockResolvedValue({ adapter, apiKey: 'k', contextText: '' }),
      search: jest.fn(),
      getProductDetail: jest.fn(),
      getAssemblies: jest.fn(),
      getAssemblyProducts: jest.fn(),
      getSuppliers: jest.fn(),
      getStatusOverview: jest.fn(),
    };
    businessTools = {
      listOrders: jest.fn(),
      getOrder: jest.fn(),
      getOrderShortages: jest.fn(),
      listPurchaseOrders: jest.fn(),
      getProductionStatus: jest.fn(),
      getOrderMoney: jest.fn(),
    };
    fileTools = { getFiles: jest.fn() };
    service = new SourcingAssistantService(sourcingAppService, businessTools, fileTools);
  });

  it('shows the catalogue tools to everyone, business tools to nobody by default', async () => {
    await service.ask(identityWith(), 'Привіт');

    expect(declaredNames()).toContain('searchProducts');
    expect(declaredNames()).not.toContain('listOrders');
    expect(declaredNames()).not.toContain('getOrderMoney');
  });

  it('opens orders to someone holding customer-orders:read, and nothing more', async () => {
    await service.ask(identityWith('customer-orders:read'), 'Що горить');

    expect(declaredNames()).toEqual(expect.arrayContaining(['listOrders', 'getOrder', 'getOrderShortages']));
    expect(declaredNames()).not.toContain('getOrderMoney');
    expect(declaredNames()).not.toContain('listPurchaseOrders');
  });

  it('opens money only to finance:read', async () => {
    await service.ask(identityWith('finance:read'), 'Скільки заплатили');
    expect(declaredNames()).toContain('getOrderMoney');
  });

  /*
   * The prompt used to state flatly that production and finance "live in
   * the main ERP". Left alone, it would now be telling someone to go
   * elsewhere for an answer the assistant is holding in its hand.
   */
  it('stops telling an order-reader that orders live somewhere else', async () => {
    await service.ask(identityWith('customer-orders:read'), 'Що горить');
    const prompt = adapter.generateContent.mock.calls[0][0][0].parts[0].text;

    expect(prompt).toContain('Про замовлення і строки');
    expect(prompt).not.toMatch(/яких тут немає \(зарплати, замовлення/);
  });

  it('still points someone without the permission at the main ERP', async () => {
    await service.ask(identityWith(), 'Скільки заплатили');
    const prompt = adapter.generateContent.mock.calls[0][0][0].parts[0].text;

    expect(prompt).toContain('фінанси');
    expect(prompt).not.toContain('Про гроші:');
  });
});

/**
 * Files reach the user as attachments, never as a URL inside the answer
 * (2026-12-15 — "фото пдф креслення і тд він не вміє").
 *
 * A presigned link is several hundred characters of signature. Pasting
 * one into the model's context costs more than the answer it decorates,
 * and a model that decides to shorten or "fix" a signed URL emits
 * something that looks like a link and 404s. So the URL is lifted out on
 * the way back from the tool and carried alongside.
 */
describe('SourcingAssistantService — files come back as attachments', () => {
  let adapter: any;
  let sourcingAppService: any;
  let fileTools: any;
  let service: SourcingAssistantService;

  const identity = { userId: 'u1', companyId: 'c1', fullName: 'Іван', isAdmin: false, permissions: new Set(['products:read']) } as any;
  const SIGNED = 'https://storage.sh-erp.pro/tenants/x/263853.pdf?X-Amz-Signature=deadbeef&X-Amz-Expires=3600';

  /** What the model was handed back after the tool ran. */
  const toolResultSeenByModel = () => adapter.generateContent.mock.calls[1][0][3].parts[0].functionResponse.response;

  beforeEach(() => {
    adapter = {
      generateContent: jest
        .fn()
        .mockResolvedValueOnce({ message: { role: 'model', parts: [{ functionCall: { name: 'getFiles', args: { article: '263853' } } }] } })
        .mockResolvedValueOnce({ message: { role: 'model', parts: [{ text: 'Є креслення і фото.' }] } }),
    };
    sourcingAppService = {
      resolveAiAdapter: jest.fn().mockResolvedValue({ adapter, apiKey: 'k', contextText: '' }),
      search: jest.fn(),
      getProductDetail: jest.fn(),
      getAssemblies: jest.fn(),
      getAssemblyProducts: jest.fn(),
      getSuppliers: jest.fn(),
      getStatusOverview: jest.fn(),
    };
    fileTools = {
      getFiles: jest.fn().mockResolvedValue({
        article: '263853',
        name: 'Опорний ролик',
        files: [
          { name: '263853.pdf', kind: 'креслення PDF', sizeKb: 240, url: SIGNED },
          { name: '263853.jpg', kind: 'фото', sizeKb: 31, url: SIGNED + '&v=2' },
        ],
      }),
    };
    service = new SourcingAssistantService(sourcingAppService, { listOrders: jest.fn() } as any, fileTools);
  });

  it('hands the files back to the caller with their URLs intact', async () => {
    const result = await service.ask(identity, 'Покажи креслення 263853');

    expect(result.files).toEqual([
      { name: '263853.pdf', kind: 'креслення PDF', url: SIGNED },
      { name: '263853.jpg', kind: 'фото', url: SIGNED + '&v=2' },
    ]);
  });

  it('never lets a signed URL into the model\'s context', async () => {
    await service.ask(identity, 'Покажи креслення 263853');

    expect(JSON.stringify(toolResultSeenByModel())).not.toContain('X-Amz-Signature');
    expect(JSON.stringify(adapter.generateContent.mock.calls)).not.toContain('X-Amz-Signature');
  });

  it('still tells the model what the files ARE, so the answer can name them', async () => {
    await service.ask(identity, 'Покажи креслення 263853');
    const seen = JSON.stringify(toolResultSeenByModel());

    expect(seen).toContain('263853.pdf');
    expect(seen).toContain('креслення PDF');
  });

  /* Every other tool returns no `files` key at all and must pass through untouched. */
  it('leaves a result without files exactly as the tool returned it', async () => {
    fileTools.getFiles.mockResolvedValue({ article: '263853', name: 'Опорний ролик', files: [], note: 'немає файлів' });

    const result = await service.ask(identity, 'Покажи креслення 263853');

    expect(result.files).toEqual([]);
    expect(toolResultSeenByModel()).toMatchObject({ note: 'немає файлів' });
  });
});

/**
 * An attached photo or PDF (2026-12-15 — "фото пдф креслення і тд він не
 * вміє"). `ClaudeAdapter` already knew how to split an image block from a
 * document block; what was missing was any way for a file to reach it.
 */
describe('SourcingAssistantService — a question with a file attached', () => {
  let adapter: any;
  let sourcingAppService: any;
  let service: SourcingAssistantService;

  const identity = { userId: 'u1', companyId: 'c1', fullName: 'Іван', isAdmin: false, permissions: new Set<string>() } as any;
  const photo = { mimeType: 'image/jpeg', data: 'BASE64BYTES' };

  /** The turn carrying the user's question, which is the last message on the first call. */
  const sentTurn = () => {
    const messages = adapter.generateContent.mock.calls[0][0];
    return messages[messages.length - 1];
  };

  beforeEach(() => {
    adapter = { generateContent: jest.fn().mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Схоже на опорний ролик.' }] } }) };
    sourcingAppService = {
      resolveAiAdapter: jest.fn().mockResolvedValue({ adapter, apiKey: 'k', contextText: '' }),
      search: jest.fn(),
      getProductDetail: jest.fn(),
      getAssemblies: jest.fn(),
      getAssemblyProducts: jest.fn(),
      getSuppliers: jest.fn(),
      getStatusOverview: jest.fn(),
    };
    service = new SourcingAssistantService(sourcingAppService, {} as any, {} as any);
  });

  it('sends the file as inline data beside the question', async () => {
    await service.ask(identity, 'Що це за деталь?', [], [photo]);

    expect(sentTurn().parts).toEqual([{ inlineData: { mimeType: 'image/jpeg', data: 'BASE64BYTES' } }, { text: 'Що це за деталь?' }]);
  });

  /* Both vendors document better results when the image precedes the text that refers to it. */
  it('puts the file before the text, not after', async () => {
    await service.ask(identity, 'Що це?', [], [photo]);

    expect(sentTurn().parts[0].inlineData).toBeDefined();
    expect(sentTurn().parts[1].text).toBe('Що це?');
  });

  it('tells the model how to treat a picture only when one is actually attached', async () => {
    await service.ask(identity, 'Що це?', [], [photo]);
    expect(adapter.generateContent.mock.calls[0][0][0].parts[0].text).toContain('До цього питання додано файл');

    adapter.generateContent.mockClear();
    await service.ask(identity, 'Скільки на складі?');
    expect(adapter.generateContent.mock.calls[0][0][0].parts[0].text).not.toContain('До цього питання додано файл');
  });

  it('sends a plain text turn when nothing is attached', async () => {
    await service.ask(identity, 'Скільки на складі?');
    expect(sentTurn().parts).toEqual([{ text: 'Скільки на складі?' }]);
  });

  /*
   * History carries text only. Replaying the image on every later turn
   * would multiply its cost by the length of the thread, for a picture
   * the model already described in words it can re-read.
   */
  it('does not resend the picture with the earlier turns', async () => {
    await service.ask(identity, 'А розміри?', [{ role: 'user', text: 'Що це?' }, { role: 'assistant', text: 'Опорний ролик.' }]);

    const everythingSent = JSON.stringify(adapter.generateContent.mock.calls[0][0]);
    expect(everythingSent).not.toContain('inlineData');
  });
});
