import { Injectable, Logger } from '@nestjs/common';
import { CodedBadRequestException } from '../../common/api-exceptions';
import { AiContentPart, AiMessage, AiToolDeclaration } from '../ai/providers/ai-provider.port';
import { ResolvedSourcingIdentity } from './sourcing-identity.service';
import { SourcingAppService } from './sourcing-app.service';
import { AssistantBusinessToolsService } from './assistant-business-tools.service';
import { AssistantFileToolsService } from './assistant-file-tools.service';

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

/**
 * A tool loop has to end even if the model keeps asking for more — each
 * round trip is a real API call.
 *
 * Raised from 5 to 12 on 2026-12-15, when the business tools landed. Five
 * was enough for the catalogue, where a question is one lookup. It is not
 * enough for "чи встигаємо по 442324": find the order, read its lines,
 * flatten the BOMs, check stock, check what is on order, then answer.
 * Hitting the cap mid-chain does not fail loudly — the model simply
 * answers from whatever it managed to gather, which looks like a
 * confident wrong answer rather than an error.
 */
export const MAX_TOOL_ROUNDS = 12;

interface AssistantTool {
  declaration: AiToolDeclaration;
  run(identity: ResolvedSourcingIdentity, args: Record<string, unknown>): Promise<unknown>;
}

export interface AssistantReply {
  answer: string;
  /** Which tools actually ran, so the UI can show what the answer was based on rather than asking for blind trust. */
  usedTools: string[];
  /**
   * Files the answer refers to, as real tappable attachments.
   *
   * These ride ALONGSIDE the text rather than inside it (2026-12-15).
   * The alternative — letting the model paste presigned URLs into its
   * answer — costs hundreds of tokens per link and invites the one
   * failure mode that cannot be recovered from: a model that "tidies up"
   * a signed URL produces a link that looks right and 404s.
   */
  files: AssistantFile[];
}

export interface AssistantFile {
  name: string;
  /** "фото", "креслення PDF", "3D-модель" — the same words a person would use asking for it. */
  kind: string;
  url: string;
}



/**
 * Moves a tool result's file URLs into `collected` and hands back the
 * result without them.
 *
 * Why the model must not see them (2026-12-15): a presigned R2 link runs
 * several hundred characters, so a part with four files would spend more
 * of the context on signatures than on the answer — and worse, a model
 * that decides to shorten or "clean up" a signed URL produces something
 * that looks like a link and 404s. Names and kinds are what an answer
 * needs to read well; the UI gets the real URLs through
 * `AssistantReply.files`.
 *
 * Shaped around `getFiles`'s own result rather than walking the whole
 * object: a blind deep scan for anything URL-ish would also strip, say, a
 * supplier's website out of a different tool's answer.
 */
function stripUrls(response: unknown, collected: AssistantFile[]): unknown {
  if (typeof response !== 'object' || response === null) return response;
  const body = response as { files?: Array<{ name?: unknown; kind?: unknown; url?: unknown }> };
  if (!Array.isArray(body.files)) return response;

  const withoutUrls = body.files.map((file) => {
    const { url, ...rest } = file;
    if (typeof url === 'string' && typeof file.name === 'string') {
      collected.push({ name: file.name, kind: typeof file.kind === 'string' ? file.kind : 'файл', url });
    }
    return rest;
  });
  return { ...body, files: withoutUrls };
}

/**
 * The permission a tool needs, from whichever service owns it.
 *
 * One lookup rather than a chain of `if`s at the call site, so adding a
 * tool to either service cannot quietly produce a tool that is offered to
 * everybody: a name missing from both tables returns undefined, and the
 * only tools deliberately in that position are the catalogue ones, which
 * every paired user may already use.
 */
function permissionForTool(name: string): string | undefined {
  if (name === 'getFiles') return AssistantFileToolsService.PERMISSION;
  return AssistantBusinessToolsService.permissionFor(name);
}

@Injectable()
export class SourcingAssistantService {
  private readonly logger = new Logger(SourcingAssistantService.name);

  constructor(
    private readonly sourcingAppService: SourcingAppService,
    private readonly businessToolsService: AssistantBusinessToolsService,
    private readonly fileToolsService: AssistantFileToolsService,
  ) {}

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

  /**
   * The catalogue tools, plus whichever business tools this person is
   * allowed to use (2026-12-15).
   *
   * Filtering by permission HERE, not only inside the tool, is what keeps
   * the model honest: a tool it was never told about is one it cannot
   * offer to use and then have to walk back. Someone without
   * `finance:read` never learns from the conversation that money is
   * visible to anyone at all. `AssistantBusinessToolsService` enforces
   * the same keys again on the way in, because a declaration list is a
   * convenience and never a security boundary.
   */
  private tools(identity: ResolvedSourcingIdentity): AssistantTool[] {
    return [
      ...this.businessTools().filter((tool) => {
        const needed = permissionForTool(tool.declaration.name);
        return !needed || identity.permissions.has(needed);
      }),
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
   * The business half of the toolbox: orders, deadlines, shortages,
   * purchasing, the shop floor, and money.
   *
   * Descriptions are written for the MODEL, not for a UI label, so each
   * one says what the tool answers in the words a person would use
   * ("що горить", "чи встигаємо") — a tool the model cannot recognise
   * from its description is a tool it never calls.
   */
  private businessTools(): AssistantTool[] {
    return [
      {
        declaration: {
          name: 'getFiles',
          description:
            'Файли, прикріплені до товару або виробу: фото, креслення PDF, DXF для розкрою, 3D-моделі. Бери це на «покажи креслення», «є фото», «скинь модель». Користувач отримає файли вкладеннями — просто назви, що знайшлось, і НЕ вигадуй посилань.',
          parameters: {
            type: 'object',
            properties: { article: { type: 'string', description: 'Артикул товару або виробу, напр. "263853"' } },
            required: ['article'],
          },
        },
        run: async (identity, args) => this.fileToolsService.getFiles(identity, { article: String(args.article ?? '') }),
      },
      {
        declaration: {
          name: 'listOrders',
          description:
            'Список замовлень клієнтів зі строками: номер, клієнт, статус, дедлайн і скільки днів лишилось. Бери це для питань «які в нас замовлення», «що горить», «що найближче по строках».',
          parameters: {
            type: 'object',
            properties: { onlyOpen: { type: 'boolean', description: 'true (за замовчуванням) — лише незавершені; false — разом із виконаними та скасованими' } },
          },
        },
        run: async (identity, args) => this.businessToolsService.listOrders(identity, { onlyOpen: args.onlyOpen as boolean | undefined }),
      },
      {
        declaration: {
          name: 'getOrder',
          description:
            'Одне замовлення детально: які вироби, скільки штук, дедлайн і скільки вже запущено у виробництво. Приймає номер замовлення або назву клієнта.',
          parameters: {
            type: 'object',
            properties: { order: { type: 'string', description: 'Номер замовлення або клієнт, напр. "442324" чи "STURTZ"' } },
            required: ['order'],
          },
        },
        run: async (identity, args) => this.businessToolsService.getOrder(identity, { order: String(args.order ?? '') }),
      },
      {
        declaration: {
          name: 'getOrderShortages',
          description:
            'Чого НЕ ВИСТАЧАЄ, щоб виконати замовлення: розкриває всі специфікації до деталей, порівнює з залишком на складі й показує, чи є вже замовлення постачальнику і чи встигне воно до дедлайну. Саме це бери для «чи встигаємо», «що треба докупити», «чому стоїть».',
          parameters: {
            type: 'object',
            properties: { order: { type: 'string', description: 'Номер замовлення або клієнт' } },
            required: ['order'],
          },
        },
        run: async (identity, args) => this.businessToolsService.getOrderShortages(identity, { order: String(args.order ?? '') }),
      },
      {
        declaration: {
          name: 'listPurchaseOrders',
          description:
            'Замовлення постачальникам: номер, постачальник, статус, коли очікуємо і яку дату підтвердив сам постачальник. Для питань «що їде», «коли буде», «що ми замовили».',
          parameters: {
            type: 'object',
            properties: { onlyOpen: { type: 'boolean', description: 'true (за замовчуванням) — лише ще не отримані' } },
          },
        },
        run: async (identity, args) => this.businessToolsService.listPurchaseOrders(identity, { onlyOpen: args.onlyOpen as boolean | undefined }),
      },
      {
        declaration: {
          name: 'getProductionStatus',
          description: 'Що зараз у виробництві: які вироби, скільки одиниць, на якому етапі та в які строки заплановано. Для «що в цеху», «що виробляємо».',
          parameters: { type: 'object', properties: {} },
        },
        run: async (identity) => this.businessToolsService.getProductionStatus(identity),
      },
      {
        declaration: {
          name: 'getOrderMoney',
          description: 'Гроші по замовленню: ціна продажу, скільки вже оплачено і який залишок. Для «чи заплатили», «скільки нам винні».',
          parameters: {
            type: 'object',
            properties: { order: { type: 'string', description: 'Номер замовлення або клієнт' } },
            required: ['order'],
          },
        },
        run: async (identity, args) => this.businessToolsService.getOrderMoney(identity, { order: String(args.order ?? '') }),
      },
    ];
  }

  /**
   * The model is told what this catalogue is actually like, because without
   * it the answers are confidently wrong in predictable ways: it invents
   * article numbers, and it reads a German part name as a brand. Everything
   * here was observed in the real data rather than assumed.
   */
  private systemPrompt(companyContext: string | null, availableTools: string[], hasAttachment = false): string {
    const has = (name: string) => availableTools.includes(name);
    const canSeeOrders = has('listOrders');
    const canSeeMoney = has('getOrderMoney');
    /*
     * The "this lives in the main ERP" line has to be built from what
     * this person can actually reach, not written once and left. Before
     * the business tools (2026-12-15) it listed production and finance as
     * absent; saying that to someone who now holds those permissions
     * would send them to another screen for an answer the assistant is
     * holding. And for someone WITHOUT the permission it still has to be
     * said, or the refusal reads as a malfunction.
     */
    const elsewhere = ['зарплати', ...(canSeeOrders ? [] : ['замовлення']), ...(canSeeMoney ? [] : ['фінанси'])];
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
      `- Якщо питання стосується даних, яких тут немає (${elsewhere.join(', ')}) — скажи, що це в основній ERP, а не тут.`,
      ...(canSeeOrders
        ? [
            '',
            'Про замовлення і строки:',
            '- `daysLeft` — скільки днів лишилось до дедлайну; відʼємне означає, що строк уже минув.',
            '- Номери замовлень у цій системі — вільний текст: буває "442324", буває "eilige Bestellung 444004 Megrame". Шукай за частиною, не за точним збігом.',
            '- На питання «чи встигаємо» НЕ відповідай із самого дедлайну. Візьми getOrderShortages: якщо дефіциту немає — встигаємо; якщо є, дивись `coveredInTime` — true означає, що потрібне вже їде і прибуде вчасно.',
            '- `inProduction` — скільки одиниць уже запущено в цех. 0 означає, що виробництво ще не починалось.',
            '- Не підсумовуй дефіцит по різних замовленнях як загальну потребу: одна й та сама деталь може бути потрібна кільком, і склад один на всіх.',
          ]
        : []),
      ...(hasAttachment
        ? [
            '',
            'До цього питання додано файл:',
            '- Опиши, що бачиш, і звʼяжи це з каталогом: знайди схожу позицію через searchProducts за формою, розміром чи написаним на деталі номером.',
            '- Якщо на фото видно артикул — шукай за ним у першу чергу, це найнадійніше.',
            '- Не стверджуй, що це конкретна позиція, якщо не впевнений. Краще назви кілька схожих і скажи, чим вони різняться.',
            '- Розміри на фото оцінювати НЕ намагайся: без масштабу це вгадування, а в каталозі позиції відрізняються саме розміром.',
          ]
        : []),
      ...(canSeeMoney
        ? [
            '',
            'Про гроші:',
            '- Видно лише ціну продажу замовлення, оплати по ньому і залишок. Собівартості й маржі тут немає — це інше право і інший екран.',
            '- Якщо ціна продажу не вказана, залишок порахувати неможливо. Так і скажи, не вигадуй нуль.',
          ]
        : []),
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
    /**
     * Files sent with THIS question (2026-12-15). Deliberately not part
     * of `history`: replaying an image on every subsequent turn would
     * multiply its cost by the length of the thread, for a picture the
     * model has already described in words it can re-read.
     */
    attachments: Array<{ mimeType: string; data: string }> = [],
  ): Promise<AssistantReply> {
    const trimmed = question.trim();
    if (trimmed.length === 0) throw new CodedBadRequestException('ASSISTANT_EMPTY_QUESTION', 'Питання порожнє.');

    // Reuses SourcingAppService's own resolver — it already handles the
    // tenant-scope requirement that AiSettingsService imposes (reading
    // prisma.tenant outside a transaction throws "No tenant context").
    const { adapter, apiKey, contextText } = await this.sourcingAppService.resolveAiAdapter(identity);
    if (!apiKey) throw new CodedBadRequestException('ASSISTANT_NOT_CONFIGURED', 'Для цієї компанії не налаштовано ключ ШІ.');
    const companyContext = contextText.trim().length > 0 ? contextText : null;

    const tools = this.tools(identity);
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
      { role: 'user', parts: [{ text: this.systemPrompt(companyContext, declarations.map((d) => d.name), attachments.length > 0) }] },
      ...priorTurns,
      {
        role: 'user',
        /*
         * Attachment first, question second. Both Anthropic and Google
         * document better results when the image precedes the text that
         * refers to it, and it costs nothing to honour.
         */
        parts: [...attachments.map((file) => ({ inlineData: { mimeType: file.mimeType, data: file.data } })), { text: trimmed }],
      },
    ];

    const usedTools: string[] = [];
    const collectedFiles: AssistantFile[] = [];
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const result = await adapter.generateContent(messages, apiKey, declarations);
      const calls = (result.message.parts ?? []).filter((p) => p.functionCall);

      if (calls.length === 0) {
        const answer = (result.message.parts ?? [])
          .map((p) => p.text ?? '')
          .join('')
          .trim();
        return { answer: answer || 'Не вдалося сформувати відповідь.', usedTools, files: collectedFiles };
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
          // Lift any presigned URLs out of the result before the model
          // ever reads it — they go to the UI as attachments instead.
          response = stripUrls(response, collectedFiles);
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

    return { answer: 'Забагато кроків пошуку — спробуйте сформулювати питання конкретніше.', usedTools, files: collectedFiles };
  }
}
