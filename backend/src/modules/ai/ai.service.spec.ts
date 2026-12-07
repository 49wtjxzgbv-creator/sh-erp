import { BadRequestException } from '@nestjs/common';
import { AiService } from './ai.service';

describe('AiService', () => {
  let service: AiService;
  let provider: any;
  let deepSeekProvider: any;
  let prisma: any;
  let settingsService: any;
  let actionsService: any;
  let toolsRegistry: any;
  let assembliesService: any;
  let customerOrdersService: any;
  let claudeProvider: any;
  let filesService: any;
  const user = { userId: 'u1', companyId: 'c1', email: 'a@b.com', roleId: 'r1' };

  beforeEach(() => {
    provider = { generateContent: jest.fn() };
    deepSeekProvider = { generateContent: jest.fn() };
    claudeProvider = { generateContent: jest.fn() };
    prisma = {
      tenant: {
        role: { findUnique: jest.fn().mockResolvedValue({ permissions: [] }) },
        assembly: { findUnique: jest.fn() },
        productionOrder: { findUnique: jest.fn() },
        product: { findMany: jest.fn().mockResolvedValue([]) },
      },
    };
    settingsService = {
      getEffectiveApiKey: jest.fn().mockResolvedValue('test-api-key'),
      getGeminiApiKey: jest.fn().mockResolvedValue('test-api-key'),
      getProvider: jest.fn().mockResolvedValue('gemini'),
      getContextText: jest.fn().mockResolvedValue(''),
    };
    actionsService = {
      checkQuota: jest.fn().mockResolvedValue(undefined),
      logUsage: jest.fn().mockResolvedValue(undefined),
      proposeAction: jest.fn(),
      confirmAction: jest.fn(),
      cancelAction: jest.fn(),
    };
    toolsRegistry = { getDeclarations: jest.fn().mockReturnValue([]), executeTool: jest.fn() };
    assembliesService = { calculateCost: jest.fn() };
    customerOrdersService = { findOne: jest.fn() };
    filesService = { getFileAssetBytes: jest.fn() };

    service = new AiService(
      provider,
      deepSeekProvider,
      claudeProvider,
      prisma,
      settingsService,
      actionsService,
      toolsRegistry,
      assembliesService,
      customerOrdersService,
      filesService,
    );
  });

  describe('provider routing (2026-09-06, DeepSeek support)', () => {
    it('routes askHelp through DeepSeek when the company picked it, using getEffectiveApiKey (not getGeminiApiKey)', async () => {
      settingsService.getProvider.mockResolvedValue('deepseek');
      settingsService.getEffectiveApiKey.mockResolvedValue('deepseek-key');
      deepSeekProvider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Відповідь від DeepSeek' }] } });

      const result = await service.askHelp(user, 'Як додати товар?');

      expect(result).toEqual({ answer: 'Відповідь від DeepSeek' });
      expect(provider.generateContent).not.toHaveBeenCalled();
      const [, apiKey] = deepSeekProvider.generateContent.mock.calls[0];
      expect(apiKey).toBe('deepseek-key');
    });

    // 2026-12-07 — "я хочу щоб саме ти був тобто ти клод".
    it('routes askHelp through Claude when the company picked it', async () => {
      settingsService.getProvider.mockResolvedValue('claude');
      settingsService.getEffectiveApiKey.mockResolvedValue('anthropic-key');
      claudeProvider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Відповідь від Claude' }] } });

      const result = await service.askHelp(user, 'Як додати товар?');

      expect(result).toEqual({ answer: 'Відповідь від Claude' });
      expect(provider.generateContent).not.toHaveBeenCalled();
      expect(deepSeekProvider.generateContent).not.toHaveBeenCalled();
      const [, apiKey] = claudeProvider.generateContent.mock.calls[0];
      expect(apiKey).toBe('anthropic-key');
    });

    /** Unlike DeepSeek, Claude HAS vision — the no-attachment guard must not widen to it. */
    it('accepts an askFullAssistant attachment when the company picked Claude', async () => {
      settingsService.getProvider.mockResolvedValue('claude');
      settingsService.getEffectiveApiKey.mockResolvedValue('anthropic-key');
      claudeProvider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'На фото болт' }] } });

      const result = await service.askFullAssistant(user, { question: 'Що на фото?', fileBase64: 'abc', fileMimeType: 'image/jpeg' } as any);

      expect(result.answer).toBe('На фото болт');
      expect(claudeProvider.generateContent).toHaveBeenCalled();
    });

    it('routes askFullAssistant through DeepSeek when the company picked it (function-calling support, follow-up)', async () => {
      settingsService.getProvider.mockResolvedValue('deepseek');
      settingsService.getEffectiveApiKey.mockResolvedValue('deepseek-key');
      deepSeekProvider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Ось відповідь від DeepSeek' }] } });

      const result = await service.askFullAssistant(user, { question: 'Скільки товару X?' } as any);

      expect(result.answer).toBe('Ось відповідь від DeepSeek');
      expect(provider.generateContent).not.toHaveBeenCalled();
      const [, apiKey] = deepSeekProvider.generateContent.mock.calls[0];
      expect(apiKey).toBe('deepseek-key');
    });

    it('refuses an askFullAssistant call with an attached file when the company picked DeepSeek (no vision)', async () => {
      settingsService.getProvider.mockResolvedValue('deepseek');

      await expect(
        service.askFullAssistant(user, { question: 'Що на цьому фото?', fileBase64: 'abc', fileMimeType: 'image/jpeg' } as any),
      ).rejects.toThrow(BadRequestException);
      expect(deepSeekProvider.generateContent).not.toHaveBeenCalled();
      expect(provider.generateContent).not.toHaveBeenCalled();
    });

    it('still allows an attached file through askFullAssistant when the company is on Gemini', async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Бачу фото' }] } });

      const result = await service.askFullAssistant(user, { question: 'Що на цьому фото?', fileBase64: 'abc', fileMimeType: 'image/jpeg' } as any);

      expect(result.answer).toBe('Бачу фото');
    });

    it('always routes recognizeInvoice through Gemini via getGeminiApiKey, even when the company picked DeepSeek', async () => {
      settingsService.getProvider.mockResolvedValue('deepseek');
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: '[]' }] } });

      await service.recognizeInvoice(user, 'base64...', 'image/jpeg');

      expect(settingsService.getGeminiApiKey).toHaveBeenCalledWith(user.companyId);
      expect(deepSeekProvider.generateContent).not.toHaveBeenCalled();
    });
  });

  describe('company context (2026-09-06 user request: "щоб діп сік розумів компанію")', () => {
    it('prepends CompanyAiSettings.contextText, if set, to the askHelp prompt', async () => {
      settingsService.getContextText.mockResolvedValue('Виробляємо конвеєрне обладнання для скляної промисловості.');
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'ok' }] } });

      await service.askHelp(user, 'Питання');

      const [contents] = provider.generateContent.mock.calls[0];
      expect(contents[0].parts[0].text).toContain('=== ПРО КОМПАНІЮ ===\nВиробляємо конвеєрне обладнання для скляної промисловості.');
    });

    it('adds nothing to the prompt when contextText is unset — byte-for-byte the same as before this feature existed', async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'ok' }] } });

      await service.askHelp(user, 'Питання');

      const [contents] = provider.generateContent.mock.calls[0];
      expect(contents[0].parts[0].text).not.toContain('ПРО КОМПАНІЮ');
    });

    it('prepends it to askFullAssistant\'s system text too', async () => {
      settingsService.getContextText.mockResolvedValue('Ми виробник конвеєрів.');
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'ok' }] } });

      await service.askFullAssistant(user, { question: 'Питання' } as any);

      const [contents] = provider.generateContent.mock.calls[0];
      expect(contents[0].parts[0].text).toContain('Ми виробник конвеєрів.');
    });
  });

  describe('askHelp — instruction-only, zero live-data access (Phase 1 §3.7)', () => {
    it('checks the quota, calls the provider with the manual text embedded, and logs usage', async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Тут відповідь' }] } });

      const result = await service.askHelp(user, 'Як додати товар?');

      expect(actionsService.checkQuota).toHaveBeenCalledWith(user);
      const [contents, apiKey] = provider.generateContent.mock.calls[0];
      expect(apiKey).toBe('test-api-key');
      expect(contents[0].parts[0].text).toContain('ІНСТРУКЦІЯ');
      expect(result).toEqual({ answer: 'Тут відповідь' });
      expect(actionsService.logUsage).toHaveBeenCalledWith(user, 'help-assistant', undefined);
    });
  });

  describe('askFullAssistant — model → tool → model loop (AI_FullAssistant.gs port)', () => {
    it('returns immediately when the model answers with no function calls', async () => {
      provider.generateContent.mockResolvedValue({
        message: { role: 'model', parts: [{ text: 'Ось відповідь' }] },
        usage: { totalTokens: 42 },
      });

      const result = await service.askFullAssistant(user, { question: 'Скільки товару X на складі?' } as any);

      expect(result.answer).toBe('Ось відповідь');
      expect(typeof result.history).toBe('string');
      expect(toolsRegistry.executeTool).not.toHaveBeenCalled();
      expect(actionsService.logUsage).toHaveBeenCalledWith(user, 'full-assistant', { totalTokens: 42 });
    });

    it('executes a requested non-critical tool and feeds the result back for a second model turn', async () => {
      provider.generateContent
        .mockResolvedValueOnce({
          message: { role: 'model', parts: [{ functionCall: { name: 'searchProducts', args: { query: 'bolt' } } }] },
        })
        .mockResolvedValueOnce({ message: { role: 'model', parts: [{ text: 'Знайдено 3 товари' }] } });

      toolsRegistry.executeTool.mockResolvedValue({ needsConfirmation: false, result: { count: 3 } });

      const result = await service.askFullAssistant(user, { question: 'Знайди болт' } as any);

      expect(toolsRegistry.executeTool).toHaveBeenCalledWith('searchProducts', { query: 'bolt' }, expect.objectContaining({ user }));
      expect(result.answer).toBe('Знайдено 3 товари');
      expect(provider.generateContent).toHaveBeenCalledTimes(2);
    });

    it('never runs a critical tool inline — proposes a durable PendingAiAction and returns pendingConfirmation instead', async () => {
      provider.generateContent.mockResolvedValueOnce({
        message: { role: 'model', parts: [{ functionCall: { name: 'adjustProductStock', args: { article: 'X', newQty: 5, reason: 'count' } } }] },
      });
      toolsRegistry.executeTool.mockResolvedValue({
        needsConfirmation: true,
        result: { status: 'needs_confirmation', action: 'adjustProductStock', args: { article: 'X', newQty: 5, reason: 'count' }, description: 'Change stock to 5' },
        pendingAction: { action: 'adjustProductStock', args: { article: 'X', newQty: 5, reason: 'count' }, description: 'Change stock to 5' },
      });
      actionsService.proposeAction.mockResolvedValue({ id: 'pa1' });

      const result = await service.askFullAssistant(user, { question: 'Зміни залишок X на 5' } as any);

      expect(actionsService.proposeAction).toHaveBeenCalledWith(user, 'adjustProductStock', { article: 'X', newQty: 5, reason: 'count' }, 'Change stock to 5');
      expect(result.pendingConfirmation).toEqual(
        expect.objectContaining({ pendingActionId: 'pa1', action: 'adjustProductStock', description: 'Change stock to 5' }),
      );
      // Only one model call — the loop must stop at the confirmation, not continue.
      expect(provider.generateContent).toHaveBeenCalledTimes(1);
    });

    it('throws after MAX_TOOL_LOOP_ITERATIONS if the model never stops calling tools', async () => {
      provider.generateContent.mockResolvedValue({
        message: { role: 'model', parts: [{ functionCall: { name: 'searchProducts', args: {} } }] },
      });
      toolsRegistry.executeTool.mockResolvedValue({ needsConfirmation: false, result: { count: 0 } });

      await expect(service.askFullAssistant(user, { question: 'нескінченний цикл' } as any)).rejects.toThrow(BadRequestException);
      expect(provider.generateContent).toHaveBeenCalledTimes(6);
    });
  });

  describe('recognizeInvoice — fuzzy-matches recognized line items against existing Products', () => {
    it('parses the model\'s JSON array and matches by exact/substring name', async () => {
      provider.generateContent.mockResolvedValue({
        message: { role: 'model', parts: [{ text: '[{"name":"Гвинт М6","qty":10}]' }] },
      });
      prisma.tenant.product.findMany.mockResolvedValue([{ article: 'SCR-M6', name: 'Гвинт М6х20' }]);

      const result = await service.recognizeInvoice(user, 'base64...', 'image/jpeg');

      expect(result).toEqual([
        expect.objectContaining({ rawName: 'Гвинт М6', qty: 10, matched: true, article: 'SCR-M6' }),
      ]);
    });

    it('throws BadRequestException when the model does not return valid JSON', async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'not json at all' }] } });
      await expect(service.recognizeInvoice(user, 'base64...', 'image/jpeg')).rejects.toThrow(BadRequestException);
    });
  });

  describe('extractBomFromDrawing — технічне креслення → чернетка специфікації', () => {
    beforeEach(() => {
      filesService.getFileAssetBytes.mockResolvedValue({
        bytes: Buffer.from('fake-pdf-bytes'),
        mimeType: 'application/pdf',
        originalName: 'drawing.pdf',
      });
    });

    it('fetches bytes server-side (never trusts a client-supplied body), sends them to Gemini, and fuzzy-matches the result', async () => {
      provider.generateContent.mockResolvedValue({
        message: { role: 'model', parts: [{ text: '[{"name":"Профіль 40x40","qty":4,"dimensions":"2000mm"}]' }] },
      });
      prisma.tenant.product.findMany.mockResolvedValue([{ id: 'p1', article: 'PR-40', name: 'Профіль 40x40' }]);

      const result = await service.extractBomFromDrawing(user, 'file-1');

      expect(filesService.getFileAssetBytes).toHaveBeenCalledWith(user, 'file-1');
      expect(settingsService.getGeminiApiKey).toHaveBeenCalledWith(user.companyId);
      expect(actionsService.checkQuota).toHaveBeenCalledWith(user);
      const [contents] = provider.generateContent.mock.calls[0];
      expect(contents[0].parts[1].inlineData).toEqual({ mimeType: 'application/pdf', data: Buffer.from('fake-pdf-bytes').toString('base64') });
      expect(result).toEqual({
        sourceFileAssetId: 'file-1',
        lines: [
          expect.objectContaining({ rawName: 'Профіль 40x40', qty: 4, dimensions: '2000mm', matched: true, productId: 'p1' }),
        ],
      });
    });

    it('always uses Gemini (vision), regardless of the company\'s chat provider setting', async () => {
      settingsService.getProvider.mockResolvedValue('deepseek');
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: '[]' }] } });
      prisma.tenant.product.findMany.mockResolvedValue([]);

      await service.extractBomFromDrawing(user, 'file-1');

      expect(settingsService.getGeminiApiKey).toHaveBeenCalled();
      expect(deepSeekProvider.generateContent).not.toHaveBeenCalled();
    });

    it('still returns the extraction result when logUsage fails (e.g. an unusually slow Gemini call outlived the ambient request transaction) — real incident, 2026-10-31', async () => {
      provider.generateContent.mockResolvedValue({
        message: { role: 'model', parts: [{ text: '[{"name":"Кутник","qty":2}]' }] },
      });
      prisma.tenant.product.findMany.mockResolvedValue([]);
      actionsService.logUsage.mockRejectedValue(new Error('Transaction already closed'));

      const result = await service.extractBomFromDrawing(user, 'file-1');

      expect(result.lines).toEqual([expect.objectContaining({ rawName: 'Кутник', qty: 2 })]);
    });

    it('defaults qty to 1 and dimensions to null when the model omits them', async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: '[{"name":"Кутник"}]' }] } });
      prisma.tenant.product.findMany.mockResolvedValue([]);

      const result = await service.extractBomFromDrawing(user, 'file-1');

      expect(result.lines[0]).toEqual(expect.objectContaining({ rawName: 'Кутник', qty: 1, dimensions: null, matched: false }));
    });

    it('throws a coded error when the model does not return valid JSON', async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'not json' }] } });
      await expect(service.extractBomFromDrawing(user, 'file-1')).rejects.toThrow(BadRequestException);
    });

    it('throws a coded error when the model returns valid JSON that is not an array', async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: '{"not":"a list"}' }] } });
      await expect(service.extractBomFromDrawing(user, 'file-1')).rejects.toThrow(BadRequestException);
    });

    it('propagates a quota-exceeded rejection before ever fetching the file or calling Gemini', async () => {
      actionsService.checkQuota.mockRejectedValue(new BadRequestException('quota exceeded'));
      await expect(service.extractBomFromDrawing(user, 'file-1')).rejects.toThrow(BadRequestException);
      expect(provider.generateContent).not.toHaveBeenCalled();
    });
  });

  describe('translateJson — Quotations language switcher (2026-09-06)', () => {
    it('sends one batched request and merges the translated values back by key', async () => {
      provider.generateContent.mockResolvedValue({
        message: { role: 'model', parts: [{ text: '{"notes":"Thank you","item_0_name":"Cabinet"}' }] },
      });

      const result = await service.translateJson(user, { notes: 'Дякуємо', item_0_name: 'Шафа' }, 'en');

      expect(actionsService.checkQuota).toHaveBeenCalledWith(user);
      const [contents] = provider.generateContent.mock.calls[0];
      expect(contents[0].parts[0].text).toContain('"notes":"Дякуємо"');
      expect(result).toEqual({ notes: 'Thank you', item_0_name: 'Cabinet' });
      expect(actionsService.logUsage).toHaveBeenCalledWith(user, 'quotation-translate', undefined);
    });

    it('skips the AI call entirely and returns the input unchanged when every field is null/empty', async () => {
      const result = await service.translateJson(user, { notes: null, unit: '' }, 'en');
      expect(provider.generateContent).not.toHaveBeenCalled();
      expect(result).toEqual({ notes: null, unit: '' });
    });

    it('leaves null fields untouched while translating the rest', async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: '{"notes":"Thank you"}' }] } });
      const result = await service.translateJson(user, { notes: 'Дякуємо', description: null }, 'en');
      expect(result).toEqual({ notes: 'Thank you', description: null });
    });

    it('throws BadRequestException when the model does not return valid JSON', async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'not json at all' }] } });
      await expect(service.translateJson(user, { notes: 'Дякуємо' }, 'en')).rejects.toThrow(BadRequestException);
    });

    it("lets a non-Quotations caller (e.g. Supplier Requests) override documentKind/usageFeature so the prompt framing and usage log aren't mislabeled as a quotation", async () => {
      provider.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: '{"description":"Bolt M8"}' }] } });

      await service.translateJson(user, { description: 'Болт М8' }, 'en', 'заявки постачальнику (назви й описи товарних позицій)', 'supplier-request-translate');

      const [contents] = provider.generateContent.mock.calls[0];
      expect(contents[0].parts[0].text).toContain('Це текст заявки постачальнику');
      expect(actionsService.logUsage).toHaveBeenCalledWith(user, 'supplier-request-translate', undefined);
    });
  });
});
