import { Injectable, Logger } from '@nestjs/common';
import { CodedBadRequestException } from '../../common/api-exceptions';
import { AiContentPart, AiMessage, AiToolDeclaration } from '../ai/providers/ai-provider.port';
import { ResolvedSourcingIdentity } from './sourcing-identity.service';
import { SourcingAppService } from './sourcing-app.service';

/**
 * A question-answering assistant inside the Mini App (2026-12-07 — "вшив
 * себе у вебзастосунок"), for the people who are already in Telegram all
 * day and should not have to open the full ERP to ask what something costs
 * or who supplies it.
 *
 * Deliberately NOT a reuse of the main ERP's `AiService`/`AiToolsRegistry`.
 * That registry's tools inject `AssembliesService`, `SalesService` and the
 * rest, so importing it here would drag Bom/Sales/Inventory into this
 * standalone process — exactly the coupling `sourcing-bot.module.ts`'s
 * header comment says this process exists to avoid. These tools are instead
 * thin wrappers over `SourcingAppService`, which already does the tenant
 * scoping, photo resolution and permission handling for every one of these
 * reads.
 *
 * READ-ONLY on purpose. The Mini App's own write paths (proposing a price,
 * updating outreach) stay behind deliberate taps with their own
 * confirmation — a chat box is the wrong place to discover that something
 * changed, and the main ERP's assistant already demonstrates the pattern of
 * never letting a model mutate without an explicit human confirm step.
 */

/** A tool loop has to end even if the model keeps asking for more — each round trip is a real API call. */
const MAX_TOOL_ROUNDS = 5;

interface AssistantTool {
  declaration: AiToolDeclaration;
  run(identity: ResolvedSourcingIdentity, args: Record<string, unknown>): Promise<unknown>;
}

export interface AssistantReply {
  answer: string;
  /** Which tools actually ran, so the UI can show what the answer was based on rather than asking for blind trust. */
  usedTools: string[];
}

@Injectable()
export class SourcingAssistantService {
  private readonly logger = new Logger(SourcingAssistantService.name);

  constructor(private readonly sourcingAppService: SourcingAppService) {}

  /**
   * The model passes whatever a human would say — and a human says
   * "281655", not "2c1a15d7-ec6b-477f-91d6-b7f15e8cfd8d". Before this,
   * `getProductDetails` handed that straight to Prisma and the query died
   * with "Error creating UUID, invalid length: expected 32, found 6"
   * (seen on production 2026-12-14, 18:51 UTC), the tool returned an
   * error, and the user got a shrug instead of an answer.
   *
   * Demanding an opaque id was the tool's problem, not the model's: the
   * article is the identifier this whole company runs on. An exact article
   * match wins; otherwise the best search hit, so "U-Blech 3661" resolves
   * too.
   */
  private static readonly UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  private async resolveProductId(identity: ResolvedSourcingIdentity, raw: string): Promise<string | null> {
    const value = raw.trim();
    if (value.length === 0) return null;
    if (SourcingAssistantService.UUID_RE.test(value)) return value;

    const found = await this.sourcingAppService.search(identity, value, undefined);
    const exact = found.items.find((p) => p.article.toLowerCase() === value.toLowerCase());
    return (exact ?? found.items[0])?.id ?? null;
  }

  private async resolveAssemblyId(identity: ResolvedSourcingIdentity, raw: string): Promise<string | null> {
    const value = raw.trim();
    if (value.length === 0) return null;
    if (SourcingAssistantService.UUID_RE.test(value)) return value;

    const list = await this.sourcingAppService.getAssemblies(identity);
    const needle = value.toLowerCase();
    const exact = list.find((a) => (a.article ?? '').toLowerCase() === needle);
    return (exact ?? list.find((a) => a.name.toLowerCase().includes(needle)))?.id ?? null;
  }

  private tools(): AssistantTool[] {
    return [
      {
        declaration: {
          name: 'searchProducts',
          description:
            'Знайти товари за артикулом, частиною назви АБО цеховою назвою ("короб", "планка"). Повертає артикул, назву, наші ціни, кількість постачальників і ЗАЛИШОК НА СКЛАДІ. Назви в каталозі переважно німецькі, тому шукай і за німецьким словом теж.',
          parameters: {
            type: 'object',
            properties: { query: { type: 'string', description: 'Артикул або частина назви' } },
            required: ['query'],
          },
        },
        run: async (identity, args) => {
          const result = await this.sourcingAppService.search(identity, String(args.query ?? ''), undefined);
          /*
           * `stockQty` was already on every row and this tool threw it
           * away (2026-12-14) — which is why "яка наявність кожного з них
           * на складі" got "не знаю" about products that had 600 in
           * stock. `aliases`/`purpose` are here so the model can confirm
           * it found the right thing when the user asked by a name that
           * appears nowhere in the catalogue.
           */
          return result.items.slice(0, 15).map((p) => ({
            id: p.id,
            article: p.article,
            name: p.name,
            nameUk: p.nameUk,
            aliases: p.aliases,
            purpose: p.purpose,
            prices: p.prices.map((x) => `${x.label}: ${x.value}`),
            supplierCount: p.supplierCount,
            stockQty: p.stockQty,
            unit: p.unit,
            weightKg: p.weightKg,
          }));
        },
      },
      {
        declaration: {
          name: 'getProductDetails',
          description:
            'Повні дані одного товару: усі наші ціни, залишок на складі та скільки з нього зарезервовано, реальні постачальники з їхніми цінами, можливі постачальники, і до яких виробів цей товар входить. Можна передати або id із searchProducts, або просто артикул (напр. "281655").',
          parameters: {
            type: 'object',
            properties: { productId: { type: 'string', description: 'id товару з searchProducts АБО артикул' } },
            required: ['productId'],
          },
        },
        run: async (identity, args) => {
          const productId = await this.resolveProductId(identity, String(args.productId ?? ''));
          if (!productId) return { error: `Товар «${String(args.productId ?? '')}» не знайдено ні за id, ні за артикулом.` };
          const d = await this.sourcingAppService.getProductDetail(identity, productId);
          return {
            article: d.article,
            name: d.name,
            nameUk: d.nameUk,
            aliases: d.aliases,
            purpose: d.purpose,
            stockQty: d.stockQty,
            reservedQty: d.reservedQty,
            unit: d.unit,
            prices: d.prices.map((x) => `${x.label}: ${x.value}`),
            realSuppliers: d.realSuppliers.map((s) => ({ name: s.name, ourPrice: s.ourPrice, supplierOfferedPrice: s.supplierOfferedPrice })),
            candidateSuppliers: d.candidateSuppliers.map((c) => ({ name: c.name, region: c.region, status: c.statusLabel })),
            usedInAssemblies: d.usedInAssemblies.map((a) => `${a.article ?? ''} ${a.name}`.trim()),
            note: d.note,
          };
        },
      },
      {
        declaration: {
          name: 'listAssemblies',
          description: 'Перелік усіх виробів (специфікацій), які компанія виготовляє, з кількістю компонентів, цеховими назвами та призначенням кожного.',
          parameters: { type: 'object', properties: {} },
        },
        run: async (identity) => {
          const list = await this.sourcingAppService.getAssemblies(identity);
          return list.slice(0, 80).map((a) => ({
            id: a.id,
            article: a.article,
            name: a.name,
            aliases: a.aliases,
            purpose: a.purpose,
            componentCount: a.componentCount,
          }));
        },
      },
      {
        declaration: {
          name: 'getAssemblyParts',
          description:
            'Усі товари, що входять у конкретний виріб (рекурсивно, через підвироби), з кількістю на один виріб. Можна передати або id із listAssemblies, або артикул чи назву виробу.',
          parameters: {
            type: 'object',
            properties: { assemblyId: { type: 'string', description: 'id виробу з listAssemblies АБО його артикул/назва' } },
            required: ['assemblyId'],
          },
        },
        run: async (identity, args) => {
          // Same article-instead-of-uuid slip as getProductDetails — see
          // resolveProductId's comment. Resolved against the assembly list
          // rather than by search, which only covers products.
          const assemblyId = await this.resolveAssemblyId(identity, String(args.assemblyId ?? ''));
          if (!assemblyId) return { error: `Виріб «${String(args.assemblyId ?? '')}» не знайдено ні за id, ні за артикулом чи назвою.` };
          const res = await this.sourcingAppService.getAssemblyProducts(identity, assemblyId, undefined, 0, undefined);
          return {
            total: res.total,
            items: res.items.map((p) => ({ article: p.article, name: p.name, qtyPerAssembly: p.qtyInAssembly, supplierCount: p.supplierCount })),
          };
        },
      },
      {
        declaration: {
          name: 'listSuppliers',
          description: 'Наші реальні постачальники та товари, які вони постачають, з цінами.',
          parameters: { type: 'object', properties: {} },
        },
        run: async (identity) => {
          const res = await this.sourcingAppService.getSuppliers(identity, 0);
          return res.items.map((s) => ({
            name: s.name,
            phone: s.phone,
            email: s.email,
            products: s.products.slice(0, 20).map((p) => ({ article: p.article, name: p.name, ourPrice: p.ourPrice })),
          }));
        },
      },
      {
        declaration: {
          name: 'getOutreachStatus',
          description: 'Зведення по роботі з можливими постачальниками: скільки на якому етапі (написали, чекаємо відповідь, є ціна, домовились, відмовили).',
          parameters: { type: 'object', properties: {} },
        },
        run: async (identity) => this.sourcingAppService.getStatusOverview(identity),
      },
    ];
  }

  /**
   * The model is told what this catalogue is actually like, because without
   * it the answers are confidently wrong in predictable ways: it invents
   * article numbers, and it reads a German part name as a brand. Everything
   * here was observed in the real data rather than assumed.
   */
  private systemPrompt(companyContext: string | null): string {
    return [
      'Ти — помічник у застосунку закупівель українського виробника конвеєрного обладнання.',
      companyContext ? `Про компанію: ${companyContext}` : '',
      '',
      'Як влаштований каталог:',
      '- Назви товарів переважно німецькі (Laserteil, Distanzhülse, Rillenkugellager, Sechskantschraube), подекуди з українськими вкрапленнями.',
      '- Розміри записані прямо в назві: "M12 x 120", "6 x 50 x 400", "di= 8.5 da=20 l= 17", підшипники — "Rillenkugellager-6002-2RS".',
      '- Багато позицій відрізняються ЛИШЕ розміром при однаковій назві. Якщо користувач не вказав розмір, а варіантів кілька — перелічи їх і попроси уточнити, не вгадуй.',
      '- Артикули: переважно 6 цифр; метизи часто мають вигляд K00048.',
      '- У товарів і виробів є поле «як називаємо» (aliases) — цехові назви, яких немає в самій назві: напр. "короб" — це U-Blech. Пошук їх враховує. Якщо щось не знайшлося за українським словом, спробуй ще раз німецьким відповідником.',
      '- Є поле «для чого» (purpose) — призначення деталі словами команди. Використовуй його, коли питають "навіщо це" або коли треба вибрати потрібний розмір із кількох схожих.',
      '',
      'Про склад:',
      '- `stockQty` — скільки фізично є на складі (сума по всіх складах), `reservedQty` — скільки з того вже обіцяно замовленням. Доступно = stockQty − reservedQty.',
      '- 0 — це факт («немає»), а не відсутність даних. Так і кажи.',
      '- Залишків по окремих складах тут немає — лише загальний. Якщо питають про конкретний склад, скажи, що це видно в основній ERP на сторінці «Залишки».',
      '',
      'Правила відповіді:',
      '- Відповідай українською, коротко й по суті. Жодної води.',
      '- Числа, ціни, артикули бери ВИКЛЮЧНО з інструментів. Якщо інструмент нічого не повернув — так і скажи, не вигадуй.',
      '- Ціни в євро. "наша ціна" — та, за якою ми купуємо; не плутай із ціною продажу.',
      '- Якщо питання стосується даних, яких тут немає (зарплати, виробництво, фінанси) — скажи, що це в основній ERP, а не тут.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  /**
   * `history` carries the earlier turns of this same conversation
   * (2026-12-14 — "хотілося б з ним говорити як з джпт"). Before it, the
   * Mini App drew a chat the model could not see: every message arrived
   * alone, so no follow-up ever resolved — "а скільки з них 4191?" had
   * nothing to resolve against. The client sends its own tail; this
   * process keeps no session, because a stored thread would be one more
   * thing to tenant-scope and expire for no gain.
   */
  async ask(
    identity: ResolvedSourcingIdentity,
    question: string,
    history: Array<{ role: 'user' | 'assistant'; text: string }> = [],
  ): Promise<AssistantReply> {
    const trimmed = question.trim();
    if (trimmed.length === 0) throw new CodedBadRequestException('ASSISTANT_EMPTY_QUESTION', 'Питання порожнє.');

    // Reuses SourcingAppService's own resolver — it already handles the
    // tenant-scope requirement that AiSettingsService imposes (reading
    // prisma.tenant outside a transaction throws "No tenant context").
    const { adapter, apiKey, contextText } = await this.sourcingAppService.resolveAiAdapter(identity);
    if (!apiKey) throw new CodedBadRequestException('ASSISTANT_NOT_CONFIGURED', 'Для цієї компанії не налаштовано ключ ШІ.');
    const companyContext = contextText.trim().length > 0 ? contextText : null;

    const tools = this.tools();
    const byName = new Map(tools.map((t) => [t.declaration.name, t]));
    const declarations = tools.map((t) => t.declaration);

    /*
     * The system prompt stays first, then the prior turns verbatim, then
     * the new question. Empty turns are dropped rather than sent as blank
     * parts — Gemini rejects a message with no content, which would turn
     * one stray empty bubble into a failed answer.
     */
    const priorTurns: AiMessage[] = history
      .filter((turn) => turn.text.trim().length > 0)
      .map((turn) => ({ role: turn.role === 'assistant' ? ('model' as const) : ('user' as const), parts: [{ text: turn.text }] }));

    const messages: AiMessage[] = [
      { role: 'user', parts: [{ text: this.systemPrompt(companyContext) }] },
      ...priorTurns,
      { role: 'user', parts: [{ text: trimmed }] },
    ];

    const usedTools: string[] = [];
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const result = await adapter.generateContent(messages, apiKey, declarations);
      const calls = (result.message.parts ?? []).filter((p) => p.functionCall);

      if (calls.length === 0) {
        const answer = (result.message.parts ?? [])
          .map((p) => p.text ?? '')
          .join('')
          .trim();
        return { answer: answer || 'Не вдалося сформувати відповідь.', usedTools };
      }

      // Echo the model's own turn back verbatim — Gemini's thinking models
      // reject a tool result whose matching call is missing its
      // thoughtSignature (see AiContentPart's own comment).
      messages.push({ role: 'model', parts: result.message.parts ?? [] });

      /*
       * ALL tool results go back in ONE message, in call order.
       *
       * Found in production (2026-12-08): DeepSeek rejected a real
       * question with "tool_call_ids did not have response messages:
       * call_2". Its adapter remembers the ids of the calls in the
       * assistant turn and consumes them on the FIRST message that
       * carries responses, so sending one response per message left
       * every call after the first unanswered. OpenAI-shaped APIs
       * reject that outright, and Gemini's own shape is one turn
       * carrying every response anyway — so this is simply the correct
       * shape, not a DeepSeek workaround.
       *
       * Order matters and is preserved: every adapter pairs these
       * positionally.
       */
      const responses: AiContentPart[] = [];
      for (const part of calls) {
        const call = part.functionCall!;
        const tool = byName.get(call.name);
        let response: unknown;
        try {
          response = tool ? await tool.run(identity, call.args ?? {}) : { error: `Невідомий інструмент ${call.name}` };
          if (tool) usedTools.push(call.name);
        } catch (err) {
          // A failing tool must not kill the whole answer — the model can
          // say what it could not look up, which beats a 500.
          this.logger.warn(`Tool ${call.name} failed: ${err instanceof Error ? err.message : err}`);
          response = { error: 'Не вдалося отримати ці дані.' };
        }
        responses.push({ functionResponse: { name: call.name, response } });
      }
      // Tool results go back as role 'user' — see AiMessage's own comment.
      messages.push({ role: 'user', parts: responses });
    }

    return { answer: 'Забагато кроків пошуку — спробуйте сформулювати питання конкретніше.', usedTools };
  }
}
