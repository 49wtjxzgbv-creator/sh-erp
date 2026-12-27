import { Injectable, Logger } from '@nestjs/common';
import type { FileDomain } from '@prisma/client';
import { PDFDocument } from 'pdf-lib';
import { PrismaService, TenantPrismaClient } from '../../prisma/prisma.service';
import { FilesService } from '../files/files.service';
import { renderHtmlToPdf } from '../../common/pdf/html-to-pdf';
import { AiSettingsService } from '../ai/ai-settings.service';
import { GeminiAdapter } from '../ai/providers/gemini.adapter';
import { DeepSeekAdapter } from '../ai/providers/deepseek.adapter';
import { ClaudeAdapter } from '../ai/providers/claude.adapter';
import { AiProviderException } from '../ai/providers/ai-provider.port';
import { EmailService } from '../notifications/email.service';
import { CodedBadRequestException, CodedForbiddenException, CodedNotFoundException } from '../../common/api-exceptions';
import { matchProductByName } from '../ai/match-products.util';
import { ResolvedSourcingIdentity } from './sourcing-identity.service';
import { PRICE_FIELDS, STATUS_LABELS, priceNumber } from './sourcing-shared';
import { flattenAssemblyProductQty } from './flatten-assembly';
import { UpdateOutreachDto } from './dto/update-outreach.dto';
import { CreateCandidateDto } from './dto/create-candidate.dto';
import { OutreachLetterRendererService } from './outreach-letter-renderer.service';
import { SourcingBotApiClient } from './sourcing-bot-api.client';
import { renderStockCostHtml } from '../reports/stock-cost-renderer';

const APP_PAGE_SIZE = 30;

/** Sentinel categoryId for the Mini App's synthetic "Всі товари" entry (2026-11-10 — "в категоріях має бути категорія всі щоб просто гортати всі товари") — no real SourcingCategory has this id, so it can never collide with one. */
export const ALL_CATEGORIES_ID = 'all';

/** Ceiling on one `getProductsByArticles` call. The densest real assembly measured (456066: a 3.7 m conveyor) has 48 distinct parts, so this is ~6x headroom — enough that no honest model hits it, small enough that a malformed one cannot turn a tap into a thousand-row query. */
const MODEL_PART_LOOKUP_CAP = 300;

/** "в категорії метизи не потрібно додавати деталі тільки з кресленнями, так як метизи йдуть стандартні і креслення на них ніхто не робить" (2026-11-12) — the PDF-attachment gate in `candidateOutreachItems` assumes a drawing exists for anything worth quoting, which is true for custom-machined parts but never true for standard fasteners (bolts, nuts, washers — nobody drafts a DIN 933 bolt). This is the category code checked to skip that gate. */
const FASTENER_CATEGORY_CODE = 'A';

/** A category product that qualifies for an outreach letter — see `candidateOutreachItems`'s own comment on why "has at least one attached PDF" is the gate, not just category membership. */
interface CandidateOutreachItem {
  id: string;
  article: string;
  name: string;
  pdfFileIds: string[];
}

/** This installation's scratch client — its orders carry placeholder names and never ship. */
const TEST_CLIENT_NAME = 'TEST';

function tenantCtx(identity: ResolvedSourcingIdentity) {
  return { companyId: identity.companyId, userId: identity.userId };
}

/** Shared by category-product-list and search rows — a lean projection, not the full detail card. */
export interface ProductRow {
  id: string;
  article: string;
  name: string;
  /** Persisted Ukrainian rendering of `name` (2026-12-08). Sent with the row so the list shows it immediately — before this the Mini App had to ASK for a translation per name, per session, and the result was never searchable. Null until the backfill has seen this product. */
  nameUk: string | null;
  /** The names the shop floor uses for this part ("короб" for a U-Blech), free text. Searched alongside `name`/`nameUk`; see productSearchClause. */
  aliases: string | null;
  /** What the part is FOR, in the team's own words. Not rendered in lists — it exists so the assistant can answer "навіщо ця деталь" and tell near-identical sizes apart. */
  purpose: string | null;
  photoUrl: string | null;
  prices: Array<{ field: string; icon: string; label: string; value: number }>;
  supplierCount: number;
  /** "щоб також писало у кожній деталі кількість яка є на складі" (2026-12-11) — Product.qty, the running total over every warehouse. 0 when there is none, never null: "немає" is a fact worth stating, not missing data. */
  stockQty: number;
  /** The company's own unit for that quantity ("шт", "кг", "м") — free text per company, so it is shown verbatim and never parsed. */
  unit: string | null;
  /** "до кожного товару ще додати вагу" (2026-11-11) — Product.weightPerUnitKg, the same field AssembliesService#calculateWeight already reads live. */
  weightKg: number | null;
  /**
   * "бажано щоб ще писало кількість деталей яка входить до цього виробу"
   * (2026-11-25) — how many of this product go into ONE unit of the
   * виріб/Assembly being browsed, aggregated across its full recursive BOM
   * (see `flattenAssemblyProductQty`’s own doc comment). Only populated by
   * `getAssemblyProducts` — `null` for category-browse/search rows, where
   * "qty per assembly" has no meaning.
   */
  qtyInAssembly: number | null;
}

/**
 * Backend for the Mini App (2026-11-10 — "веб версію як застосунок") —
 * read-mostly endpoints mirroring exactly what `SourcingBotService`'s chat
 * flow already shows (same `PRICE_FIELDS`/`STATUS_LABELS`, same
 * most-recent-photo rule, same category-scoped candidate suppliers), just
 * returned as JSON for a UI to render instead of formatted chat messages.
 */
@Injectable()
export class SourcingAppService {
  private readonly logger = new Logger(SourcingAppService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly filesService: FilesService,
    private readonly aiSettingsService: AiSettingsService,
    private readonly geminiAdapter: GeminiAdapter,
    private readonly deepSeekAdapter: DeepSeekAdapter,
    private readonly claudeAdapter: ClaudeAdapter,
    private readonly emailService: EmailService,
    private readonly outreachLetterRenderer: OutreachLetterRendererService,
    private readonly botApi: SourcingBotApiClient,
  ) {}

  async getCategories(identity: ResolvedSourcingIdentity) {
    return this.prisma.runInTenantTransaction(tenantCtx(identity), (tx) =>
      tx.sourcingCategory.findMany({
        where: { deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true,
          code: true,
          name: true,
          _count: { select: { products: { where: { deletedAt: null } } } },
        },
      }),
    ).then((categories) =>
      categories.map((c) => ({ id: c.id, code: c.code, name: c.name, productCount: c._count.products })),
    );
  }

  /** Most-recent `PRODUCT_PHOTO` per product id, as presigned URLs — one batched lookup per page instead of N+1. */
  private async photoUrlsByProductId(tx: TenantPrismaClient, identity: ResolvedSourcingIdentity, productIds: string[]): Promise<Map<string, string>> {
    return this.photoUrlsByEntityId(tx, identity, 'Product', 'PRODUCT_PHOTO', productIds);
  }

  /** Most-recent photo per entity id, as presigned URLs — one batched lookup, used for both Product (PRODUCT_PHOTO) and Assembly (ASSEMBLY_PHOTO) list thumbnails. */
  private async photoUrlsByEntityId(
    tx: TenantPrismaClient,
    identity: ResolvedSourcingIdentity,
    entityType: string,
    domain: FileDomain,
    entityIds: string[],
  ): Promise<Map<string, string>> {
    if (entityIds.length === 0) return new Map();
    const photos = await tx.fileAsset.findMany({
      where: { entityType, entityId: { in: entityIds }, domain, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, entityId: true },
    });
    const photoIdByEntityId = new Map<string, string>();
    for (const p of photos) if (!photoIdByEntityId.has(p.entityId)) photoIdByEntityId.set(p.entityId, p.id);

    const urlByEntityId = new Map<string, string>();
    await Promise.all(
      [...photoIdByEntityId.entries()].map(async ([entityId, photoId]) => {
        const { downloadUrl } = await this.filesService.getDownloadUrl({ userId: identity.userId, companyId: identity.companyId }, photoId);
        urlByEntityId.set(entityId, downloadUrl);
      }),
    );
    return urlByEntityId;
  }

  /** Batched team-shared note lookup — "нотатки до товару/постачальника... видимий усій команді" (2026-11-10), same `entityType`/`entityId` convention `photoUrlsByEntityId` already uses. */
  private async notesByEntityId(
    tx: TenantPrismaClient,
    entityType: string,
    entityIds: string[],
  ): Promise<Map<string, { note: string; updatedAt: Date }>> {
    if (entityIds.length === 0) return new Map();
    const rows = await tx.sourcingNote.findMany({
      where: { entityType, entityId: { in: entityIds } },
      select: { entityId: true, note: true, updatedAt: true },
    });
    return new Map(rows.map((r) => [r.entityId, { note: r.note, updatedAt: r.updatedAt }]));
  }

  /**
   * "нотатки до товару/постачальника — короткий текстовий комент, видимий
   * усій команді" (2026-11-10). A trimmed-empty note DELETES the row
   * rather than storing an empty string — mirrors
   * AiSettingsService#updateSettings's own "'' means unset" convention —
   * so a cleared note genuinely disappears instead of lingering as a
   * blank row forever.
   */
  async upsertNote(identity: ResolvedSourcingIdentity, entityType: string, entityId: string, note: string): Promise<{ note: string | null }> {
    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const trimmed = note.trim();
      if (trimmed.length === 0) {
        await tx.sourcingNote.deleteMany({ where: { entityType, entityId } });
        return { note: null };
      }
      await tx.sourcingNote.upsert({
        where: { companyId_entityType_entityId: { companyId: identity.companyId, entityType, entityId } },
        create: { entityType, entityId, note: trimmed, updatedByUserId: identity.userId } as any,
        update: { note: trimmed, updatedByUserId: identity.userId },
      });
      return { note: trimmed };
    });
  }

  /** ALL `PRODUCT_PHOTO` rows for ONE product, newest first, as presigned URLs — unlike `photoUrlsByProductId` (list views, one thumbnail each), the product-detail card shows every photo ever uploaded for a gallery/lightbox, not just the latest. */
  private async allPhotoUrlsForProduct(tx: TenantPrismaClient, identity: ResolvedSourcingIdentity, productId: string): Promise<string[]> {
    const photos = await tx.fileAsset.findMany({
      where: { entityType: 'Product', entityId: productId, domain: 'PRODUCT_PHOTO', deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    return Promise.all(
      photos.map(async (p) => (await this.filesService.getDownloadUrl({ userId: identity.userId, companyId: identity.companyId }, p.id)).downloadUrl),
    );
  }

  /**
   * A usable 3D model PLUS any PDF/DXF among this entity's own documents
   * (2026-11-10 — "і 3д" / "щоб у картку товару підтягувався пдф файл і
   * dxf якщо вони є"). Neither Products nor Assemblies get a dedicated
   * 3D-model upload slot — a `.glb` or `.step` (auto-converted to `.glb`
   * by StepConversionService) simply lives among the entity's own
   * documents. One batched `listForEntities` call serves both:
   * `listForEntities` already resolves every conversion/optimization
   * variant to a presigned URL (see its own header comments) — the model
   * URL applies the same per-file precedence `ArViewButton`/the BOM 3D
   * viewer use (optimized > mobile-optimized > STEP-converted >
   * already-.glb), and then, across files, prefers a STEP-derived model
   * over a directly-uploaded .glb (see the selection below); the
   * PDF/DXF list excludes whatever file that model URL came from, so the
   * same file never shows up twice (once as "🧊 3D", once again as a
   * plain document link). 2026-11-25 ("також щоб можна було відкрити
   * фото виробу та 3д модель"): generalized from Product-only to also
   * serve a виріб's own header (`getAssembly`) — same document pipeline,
   * just `ASSEMBLY_DOCUMENT` instead of `PRODUCT_DOCUMENT`.
   */
  private async findModelAndDocuments(
    identity: ResolvedSourcingIdentity,
    entityType: 'Product' | 'Assembly',
    entityId: string,
  ): Promise<{ modelUrl: string | null; arModelUrl: string | null; documents: Array<{ id: string; name: string; url: string }> }> {
    const byEntityId = await this.filesService.listForEntities(
      { userId: identity.userId, companyId: identity.companyId },
      entityType,
      [entityId],
      [entityType === 'Product' ? 'PRODUCT_DOCUMENT' : 'ASSEMBLY_DOCUMENT'],
    );
    const files = byEntityId[entityId] ?? [];

    const models = files.flatMap((file) => {
      const url = file.optimizedDownloadUrl ?? file.mobileOptimizedDownloadUrl ?? file.convertedDownloadUrl ?? (/\.glb$/i.test(file.originalName) ? file.downloadUrl : undefined);
      // `convertedDownloadUrl` is set by StepConversionService and nothing
      // else, so it is exactly the "this GLB came from a STEP" flag.
      //
      // AR gets its OWN variant, and must: `optimizedDownloadUrl` carries
      // EXT_mesh_gpu_instancing, which model-viewer's bundled USDZExporter
      // silently flattens to a single copy of each repeated part — an
      // assembly missing every duplicate bolt in iOS Quick Look. See
      // GlbOptimizationService's header for the full finding. Falls back to
      // the ordinary model only when no AR variant was generated.
      return url ? [{ id: file.id, url, arUrl: file.arOptimizedDownloadUrl ?? file.convertedDownloadUrl ?? url, fromStep: Boolean(file.convertedDownloadUrl) }] : [];
    });
    // A STEP-derived model outranks a directly-uploaded .glb no matter which
    // was uploaded later. MEASURED over all 60 production assembly models
    // (2026-12-08), and the reason the 3D explorer looked broken: a GLB
    // exported straight out of CAD usually carries NO part names at all —
    // 23 of those 60 models are 100% "Твердое тело1"/"mesh0" — while the GLB
    // our own converter writes from the same виріб's STEP is named for every
    // single solid (456066: 227/227 named, against 130/130 unnamed in the
    // .glb uploaded beside it). `files` is newest-first, so before this the
    // winner was whichever file happened to be uploaded last.
    const model = models.find((m) => m.fromStep) ?? models[0];
    const modelUrl = model?.url ?? null;
    const arModelUrl = model?.arUrl ?? null;
    const modelFileId = model?.id ?? null;

    const documents = files
      .filter((f) => f.id !== modelFileId && /\.(pdf|dxf)$/i.test(f.originalName))
      .map((f) => ({ id: f.id, name: f.originalName, url: f.downloadUrl }));

    return { modelUrl, arModelUrl, documents };
  }

  private toPriceList(product: Record<string, unknown>): ProductRow['prices'] {
    return PRICE_FIELDS.map(({ field, icon, label }) => {
      const value = priceNumber(product[field]);
      return value === null ? null : { field, icon, label, value };
    }).filter((x): x is NonNullable<typeof x> => x !== null);
  }

  private readonly productRowSelect = {
    id: true,
    article: true,
    name: true,
    nameUk: true,
    aliases: true,
    purpose: true,
    germanPriceExclVat: true,
    germanPriceInclVat: true,
    localPriceExclVat: true,
    localPriceInclVat: true,
    sellPriceEur: true,
    weightPerUnitKg: true,
    // "щоб також писало у кожній деталі кількість яка є на складі"
    // (2026-12-11). `Product.qty` is a denormalized total across every
    // warehouse — StockService maintains it alongside the per-warehouse
    // rows (see WarehouseStock's own header comment). Verified against
    // production before relying on it: for all 222 products that have
    // stock rows, `products.qty` equals `SUM(warehouse_stock.qty)`
    // exactly, so this reads one column instead of joining eight
    // warehouses per row.
    qty: true,
    unit: { select: { name: true } },
    _count: { select: { suppliers: true } },
  } as const;

  /** Shared by category/assembly product lists and search — one `where` clause in, one paginated+photo-attached `ProductRow[]` out. Not used by `getProductDetail`'s own full card, which needs more fields than this lean projection. */
  /**
   * "фільтри в списку товарів — лише без жодного постачальника / лише без
   * ціни" (2026-11-10) — applied as a plain `where` extension so it
   * composes with each caller's own scoping (category/assembly/search)
   * rather than needing its own query path. `noPrice` means our own
   * `sellPriceEur` specifically — the one field every price chip and cost
   * calculation in this app is pinned to (see `AssembliesService`'s own
   * header comment on that convention) — not any of the other four
   * informational price fields.
   */
  /**
   * What a free-text product query matches (2026-12-08).
   *
   * `nameUk` is in here because 339 of this company's 398 catalogue names
   * are Latin-only German: before this, typing "болт" or "підшипник"
   * matched nothing for 85% of the catalogue, even though the Mini App
   * could already translate those names on demand — that translation just
   * lived in a client cache where no query could see it.
   *
   * One helper rather than the same OR array written out at three call
   * sites (category list, assembly parts, global search), which is how the
   * three would have drifted the moment a fourth searchable field appeared.
   */
  private productSearchClause(search: string) {
    const contains = { contains: search, mode: 'insensitive' as const };
    /*
     * `aliases` joined the list for a question this bot got wrong in front
     * of the user (2026-12-14): "які короба в нас є". The catalogue calls
     * them "U-Blech" — seven products, with stock — and nobody had ever
     * written down that the shop floor says "короб", so the search
     * honestly returned nothing and the assistant said it did not know.
     * The field is free text people fill in on the product card.
     */
    return [{ article: contains }, { name: contains }, { nameUk: contains }, { aliases: contains }];
  }

  private applyProductFilter(where: Record<string, unknown>, filter: string | undefined): Record<string, unknown> {
    if (filter === 'noSupplier') return { ...where, suppliers: { none: {} } };
    if (filter === 'noPrice') return { ...where, sellPriceEur: null };
    return where;
  }

  private async queryProductRows(
    tx: TenantPrismaClient,
    identity: ResolvedSourcingIdentity,
    where: Record<string, unknown>,
    pagination: { skip?: number; take?: number } = {},
    qtyByProductId?: Map<string, number>,
  ): Promise<{ items: ProductRow[]; total: number }> {
    const [total, products] = await Promise.all([
      tx.product.count({ where }),
      tx.product.findMany({ where, orderBy: { article: 'asc' }, select: this.productRowSelect, ...pagination }),
    ]);
    const photoUrlByProductId = await this.photoUrlsByProductId(tx, identity, products.map((p) => p.id));
    const items: ProductRow[] = products.map((p) => ({
      id: p.id,
      article: p.article,
      name: p.name,
      nameUk: p.nameUk,
      aliases: p.aliases,
      purpose: p.purpose,
      photoUrl: photoUrlByProductId.get(p.id) ?? null,
      prices: this.toPriceList(p),
      stockQty: priceNumber(p.qty) ?? 0,
      unit: p.unit?.name ?? null,
      supplierCount: p._count.suppliers,
      weightKg: priceNumber(p.weightPerUnitKg),
      qtyInAssembly: qtyByProductId?.get(p.id) ?? null,
    }));
    return { items, total };
  }

  async getCategoryProducts(identity: ResolvedSourcingIdentity, categoryId: string, search: string | undefined, page: number, filter?: string) {
    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const where = this.applyProductFilter(
        {
          sourcingCategoryId: categoryId === ALL_CATEGORIES_ID ? { not: null } : categoryId,
          deletedAt: null,
          ...(search ? { OR: this.productSearchClause(search) } : {}),
        },
        filter,
      );
      const { items, total } = await this.queryProductRows(tx, identity, where, { skip: page * APP_PAGE_SIZE, take: APP_PAGE_SIZE });
      return { items, total, page, pageSize: APP_PAGE_SIZE, hasMore: (page + 1) * APP_PAGE_SIZE < total };
    });
  }

  /**
   * "пошук товарів не по категоріям а по виробах... відкриваємо
   * [специфікацію] і у нас весь список товарів які в неї входять"
   * (2026-11-10) — every real `Assembly` ("специфікація"/виріб this
   * company manufactures), for a browse mode orthogonal to sourcing
   * categories. `componentCount` is the cheap DIRECT line count (for the
   * list screen only) — the real, recursively-flattened leaf product
   * list is computed on demand in `getAssemblyProducts` below, same
   * "cheap for the list, real query on drill-down" split as categories.
   */
  async getAssemblies(identity: ResolvedSourcingIdentity) {
    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      // "список виробів має бути сортований по кількості компонентів від
      // більшої кількості до меншої" (2026-11-25) — same `componentCount`
      // (direct BOM-line count) AssemblyCard already shows per row, just
      // now the list's own order instead of alphabetical.
      const assemblies = await tx.assembly.findMany({
        where: { deletedAt: null },
        orderBy: { components: { _count: 'desc' } },
        select: { id: true, name: true, article: true, aliases: true, purpose: true, _count: { select: { components: true } } },
      });
      // "у списку виробів також має бути фото виробу" (2026-11-10)
      const photoUrlByAssemblyId = await this.photoUrlsByEntityId(tx, identity, 'Assembly', 'ASSEMBLY_PHOTO', assemblies.map((a) => a.id));
      return assemblies.map((a) => ({
        id: a.id,
        name: a.name,
        article: a.article,
        // Same shop-floor-vocabulary problem as products: a виріб gets
        // called by its own names too, and the assistant needs them to
        // recognise what it found (2026-12-14).
        aliases: a.aliases,
        purpose: a.purpose,
        componentCount: a._count.components,
        photoUrl: photoUrlByAssemblyId.get(a.id) ?? null,
      }));
    });
  }

  /**
   * "там перелік товарів... бажано щоб вгорі фото виробу артикул назва"
   * (2026-11-25) — the single-assembly counterpart to `getAssemblies`
   * above, for the parts-list screen's own header (opened by id from the
   * list, which carries no state across the navigation) so it doesn't
   * drop straight into the flat parts list with no context for what виріб
   * they're even looking at.
   */
  async getAssembly(identity: ResolvedSourcingIdentity, assemblyId: string) {
    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const assembly = await tx.assembly.findUnique({
        where: { id: assemblyId },
        select: { id: true, name: true, article: true, deletedAt: true, _count: { select: { components: true } } },
      });
      if (!assembly || assembly.deletedAt) throw new CodedNotFoundException('SOURCING_ASSEMBLY_NOT_FOUND', 'Assembly not found.');
      const photoUrlByAssemblyId = await this.photoUrlsByEntityId(tx, identity, 'Assembly', 'ASSEMBLY_PHOTO', [assembly.id]);
      // "також щоб можна було відкрити фото виробу та 3д модель" (2026-11-25)
      const { modelUrl, arModelUrl } = await this.findModelAndDocuments(identity, 'Assembly', assembly.id);
      return {
        id: assembly.id,
        name: assembly.name,
        article: assembly.article,
        componentCount: assembly._count.components,
        photoUrl: photoUrlByAssemblyId.get(assembly.id) ?? null,
        modelUrl,
        arModelUrl,
      };
    });
  }

  /**
   * Every real `Product` anywhere in `assemblyId`'s BOM tree, at ANY depth,
   * mapped to how many of it go into ONE unit of the root assembly — same
   * cycle-guard shape as `AssembliesService#flattenRequirements` (private
   * there, so reimplemented here rather than exported just for this one
   * caller). 2026-11-25 ("бажано щоб ще писало кількість деталей яка
   * входить до цього виробу"): this used to return a plain distinct id
   * `Set` with no quantity at all — a sourcing tool only ever needed "which
   * parts," not "how many" — but browsing a виріб's own parts list is
   * exactly where that number matters.
   *
   * Walks breadth-first BY LEVEL rather than recursing node-by-node
   * (2026-11-11) — the original per-node recursion issued one
   * `assemblyComponent.findMany` per sub-assembly, sequentially, which is
   * a real N+1 chain for a wide/deep BOM tree. Batching every assembly id
   * at the current depth into a single `{ in: [...] }` query cuts that to
   * one round-trip per LEVEL instead of per NODE. `assemblyMultiplier`
   * accumulates every contribution arriving at the SAME sub-assembly
   * WITHIN one level before that level's query runs, so a sub-assembly
   * shared by two siblings at the same depth still gets its full combined
   * quantity. A sub-assembly reached again at a DIFFERENT depth (a rarer
   * diamond-shaped BOM) still only contributes via whichever path reaches
   * it first — same `visited`-driven limitation the old distinct-set
   * version already had, just now one that could under-count instead of
   * being a harmless no-op; accepted rather than giving up the level-batched
   * query shape for a rare case.
   */
  async getAssemblyProducts(identity: ResolvedSourcingIdentity, assemblyId: string, search: string | undefined, page: number, filter?: string) {
    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const qtyByProductId = await flattenAssemblyProductQty(tx, assemblyId);
      const productIds = [...qtyByProductId.keys()];
      if (productIds.length === 0) return { items: [], total: 0, page, pageSize: APP_PAGE_SIZE, hasMore: false };

      const where = this.applyProductFilter(
        {
          id: { in: productIds },
          deletedAt: null,
          ...(search ? { OR: this.productSearchClause(search) } : {}),
        },
        filter,
      );
      const { items, total } = await this.queryProductRows(tx, identity, where, { skip: page * APP_PAGE_SIZE, take: APP_PAGE_SIZE }, qtyByProductId);
      return { items, total, page, pageSize: APP_PAGE_SIZE, hasMore: (page + 1) * APP_PAGE_SIZE < total };
    });
  }

  /**
   * Resolve the part names read out of a 3D model to catalogue rows
   * (2026-12-08 — "при натисканні на деталь щоб... показувало що саме це
   * за деталь").
   *
   * Matching goes through `matchProductByName`, the SAME function the main
   * ERP's "креслення → специфікація" STEP import uses
   * (StepBomExtractionService). That is the whole point of this method
   * existing rather than a simpler article lookup: the first version here
   * matched only a leading article, so the site recognised a part and the
   * Mini App did not — reported by the user as "на сайті розпізнає, а в
   * додатку ні". Two surfaces reading the same CAD file must not disagree
   * about what a part is, and the only way to guarantee that is to run one
   * matcher, not two that happen to agree today.
   *
   * It matches exact article, then exact name, then substring either way
   * on both — which is why "ISO 4017 - M8 x 30-Nzn", carrying no article
   * at all, still finds its catalogue entry.
   *
   * The browser reads the names because the model is already downloaded
   * there for rendering; re-parsing a 5 MB mesh server-side per request
   * would not be. What the browser cannot do is match them.
   */
  async matchModelParts(identity: ResolvedSourcingIdentity, names: string[]) {
    const wanted = [...new Set(names.map((n) => n.trim()).filter(Boolean))].slice(0, MODEL_PART_LOOKUP_CAP);
    if (wanted.length === 0) return { items: [] as Array<{ rawName: string; product: ProductRow | null }> };

    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      // The matcher needs the whole catalogue in memory — it is the same
      // full-table read StepBomExtractionService does, and at ~400 rows per
      // company that is cheaper than one query per part name.
      const products = await tx.product.findMany({ where: { deletedAt: null } });
      const matchByName = new Map<string, (typeof products)[number]>();
      for (const rawName of wanted) {
        const match = matchProductByName(rawName, products as never);
        if (match) matchByName.set(rawName, match);
      }

      const matchedIds = [...new Set([...matchByName.values()].map((p) => p.id))];
      const rows = await tx.product.findMany({ where: { id: { in: matchedIds } }, select: this.productRowSelect });
      const photoUrlByProductId = await this.photoUrlsByProductId(tx, identity, matchedIds);
      const rowById = new Map(
        rows.map((p) => [
          p.id,
          {
            id: p.id,
            article: p.article,
            name: p.name,
            nameUk: p.nameUk,
            aliases: p.aliases,
            purpose: p.purpose,
            photoUrl: photoUrlByProductId.get(p.id) ?? null,
            prices: this.toPriceList(p),
            stockQty: priceNumber(p.qty) ?? 0,
            unit: p.unit?.name ?? null,
            supplierCount: p._count.suppliers,
            weightKg: priceNumber(p.weightPerUnitKg),
            qtyInAssembly: null,
          } satisfies ProductRow,
        ]),
      );

      return {
        items: wanted.map((rawName) => {
          const match = matchByName.get(rawName);
          return { rawName, product: match ? rowById.get(match.id) ?? null : null };
        }),
      };
    });
  }

  /**
   * Capped at `APP_PAGE_SIZE` results, same as every other list here — but
   * unlike those, this used to return only `{ items }` with no `total`, so
   * a query matching more than that cap silently truncated with zero
   * indication the result was cut off (2026-11-11). `hasMore` lets the
   * search screen show "показано перші N з total" instead.
   */
  async search(identity: ResolvedSourcingIdentity, query: string, filter?: string) {
    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const where = this.applyProductFilter(
        {
          sourcingCategoryId: { not: null },
          deletedAt: null,
          OR: this.productSearchClause(query),
        },
        filter,
      );
      const [total, products] = await Promise.all([
        tx.product.count({ where }),
        tx.product.findMany({ where, orderBy: { article: 'asc' }, take: APP_PAGE_SIZE, select: this.productRowSelect }),
      ]);
      const photoUrlByProductId = await this.photoUrlsByProductId(tx, identity, products.map((p) => p.id));
      const items: ProductRow[] = products.map((p) => ({
        id: p.id,
        article: p.article,
        name: p.name,
        nameUk: p.nameUk,
        aliases: p.aliases,
        purpose: p.purpose,
        photoUrl: photoUrlByProductId.get(p.id) ?? null,
        prices: this.toPriceList(p),
        stockQty: priceNumber(p.qty) ?? 0,
        unit: p.unit?.name ?? null,
        supplierCount: p._count.suppliers,
        weightKg: priceNumber(p.weightPerUnitKg),
        qtyInAssembly: null,
      }));
      return { items, total, hasMore: total > items.length };
    });
  }

  /** Full detail card — same data `SourcingBotService#sendProductDetail` sends as a chat message, as JSON. */
  async getProductDetail(identity: ResolvedSourcingIdentity, productId: string) {
    const result = await this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const product = await tx.product.findUnique({
        where: { id: productId },
        select: {
          id: true,
          article: true,
          name: true,
          nameUk: true,
          aliases: true,
          purpose: true,
          sourcingCategoryId: true,
          germanPriceExclVat: true,
          germanPriceInclVat: true,
          localPriceExclVat: true,
          localPriceInclVat: true,
          sellPriceEur: true,
          qty: true,
          unit: { select: { name: true } },
          weightPerUnitKg: true,
        },
      });
      if (!product) return null;

      const supplierLinks = await tx.productSupplier.findMany({
        where: { productId },
        select: { price: true, supplierOfferedPrice: true, supplier: { select: { id: true, name: true } } },
      });

      // "правка ціни щоб було тільки через підтвердження в основній erp"
      // (2026-11-10) — shown so staff don't propose the same change twice
      // while an earlier one is still awaiting review.
      const pendingProposals = await tx.sourcingPriceProposal.findMany({
        where: { productId, status: 'PENDING' },
        select: { supplierId: true, proposedPriceEur: true, note: true },
      });
      const pendingProposalBySupplierId = new Map(pendingProposals.map((p) => [p.supplierId, p]));

      const photoUrls = await this.allPhotoUrlsForProduct(tx, identity, product.id);
      const { modelUrl, arModelUrl, documents } = await this.findModelAndDocuments(identity, 'Product', product.id);

      /*
       * How much of that stock is already spoken for (2026-12-11). The
       * list rows deliberately carry the plain total — one column, no
       * join — but a card the user opened to decide something has to say
       * when the shelf is full and every piece is held for an order.
       * Aggregated over every warehouse, same as `Product.qty` itself.
       */
      const held = await tx.warehouseStock.aggregate({ where: { productId: product.id }, _sum: { reservedQty: true } });
      const reservedQty = priceNumber(held._sum.reservedQty) ?? 0;

      const candidates = product.sourcingCategoryId
        ? await tx.sourcingCandidateSupplier.findMany({
            where: { categoryId: product.sourcingCategoryId, deletedAt: null },
            include: { outreach: true },
            orderBy: { createdAt: 'asc' },
          })
        : [];

      const category = product.sourcingCategoryId
        ? await tx.sourcingCategory.findUnique({ where: { id: product.sourcingCategoryId }, select: { id: true, name: true, rfqTemplate: true } })
        : null;

      // "в описі також має писати до якого виробу специфікації він
      // належить" (2026-11-10) — reverse lookup, same shape ProductsService
      // #getUsedInAssemblies already uses in the main ERP's own product
      // detail page. Direct parents only (this component line's own
      // assembly), not a recursive "grandparent" walk — matches what the
      // user actually asked for ("до якого виробу він належить").
      const assemblyLinks = await tx.assemblyComponent.findMany({
        where: { productId: product.id, componentType: 'PRODUCT', assembly: { deletedAt: null } },
        select: { assembly: { select: { id: true, name: true, article: true } } },
      });
      const usedInAssemblies = [...new Map(assemblyLinks.map((l) => [l.assembly.id, l.assembly])).values()];
      const assemblyPhotoUrlById = await this.photoUrlsByEntityId(tx, identity, 'Assembly', 'ASSEMBLY_PHOTO', usedInAssemblies.map((a) => a.id));

      // "нотатки до товару/постачальника... видимий усій команді" (2026-11-10)
      const noteByProductId = await this.notesByEntityId(tx, 'Product', [product.id]);

      return { product, supplierLinks, photoUrls, reservedQty, modelUrl, arModelUrl, documents, candidates, category, usedInAssemblies, assemblyPhotoUrlById, noteByProductId, pendingProposalBySupplierId };
    });

    if (!result) throw new CodedNotFoundException('SOURCING_PRODUCT_NOT_FOUND', 'Product not found.');
    const { product, supplierLinks, photoUrls, reservedQty, modelUrl, arModelUrl, documents, candidates, category, usedInAssemblies, assemblyPhotoUrlById, noteByProductId, pendingProposalBySupplierId } = result;

    return {
      id: product.id,
      article: product.article,
      name: product.name,
      nameUk: product.nameUk,
      aliases: product.aliases,
      purpose: product.purpose,
      photoUrls,
      modelUrl,
      arModelUrl,
      documents,
      prices: this.toPriceList(product),
      stockQty: priceNumber(product.qty) ?? 0,
      reservedQty,
      unit: product.unit?.name ?? null,
      weightKg: priceNumber(product.weightPerUnitKg),
      note: noteByProductId.get(product.id)?.note ?? null,
      category: category ? { id: category.id, name: category.name, rfqTemplate: category.rfqTemplate } : null,
      usedInAssemblies: usedInAssemblies.map((a) => ({
        id: a.id,
        name: a.name,
        article: a.article,
        photoUrl: assemblyPhotoUrlById.get(a.id) ?? null,
      })),
      realSuppliers: supplierLinks.map((link) => {
        const pending = pendingProposalBySupplierId.get(link.supplier.id);
        return {
          id: link.supplier.id,
          name: link.supplier.name,
          ourPrice: priceNumber(link.price),
          supplierOfferedPrice: priceNumber(link.supplierOfferedPrice),
          pendingProposal: pending ? { proposedPriceEur: Number(pending.proposedPriceEur), note: pending.note } : null,
        };
      }),
      candidateSuppliers: candidates.map((c) => ({
        id: c.id,
        name: c.name,
        region: c.region,
        location: c.location,
        phone: c.phone,
        email: c.email,
        website: c.website,
        whatTheyDo: c.whatTheyDo,
        status: c.outreach?.status ?? 'NOT_CONTACTED',
        statusLabel: STATUS_LABELS[c.outreach?.status ?? 'NOT_CONTACTED'],
      })),
    };
  }

  /**
   * Every real, already-onboarded Supplier linked to at least one tracked
   * product, with their linked products — paginated by SUPPLIER
   * (2026-11-11; this list had no pagination at all before, unlike every
   * product list in this service). Fetches the page of suppliers first,
   * then only the links/notes/pending-proposals for just those suppliers
   * — not every link in the company, same "paginate the real unit, then
   * batch-fetch its details" shape `queryProductRows` already uses.
   */
  async getSuppliers(identity: ResolvedSourcingIdentity, page = 0) {
    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const supplierWhere = { productLinks: { some: { product: { sourcingCategoryId: { not: null }, deletedAt: null } } } };
      const [total, supplierRows] = await Promise.all([
        tx.supplier.count({ where: supplierWhere }),
        tx.supplier.findMany({
          where: supplierWhere,
          orderBy: { name: 'asc' },
          select: { id: true, name: true, phone: true, email: true },
          skip: page * APP_PAGE_SIZE,
          take: APP_PAGE_SIZE,
        }),
      ]);
      if (supplierRows.length === 0) return { items: [], total, page, pageSize: APP_PAGE_SIZE, hasMore: false };

      const supplierIds = supplierRows.map((s) => s.id);
      const links = await tx.productSupplier.findMany({
        where: { supplierId: { in: supplierIds }, product: { sourcingCategoryId: { not: null }, deletedAt: null } },
        select: {
          supplierId: true,
          price: true,
          supplierOfferedPrice: true,
          product: { select: { id: true, article: true, name: true } },
        },
      });

      // "цей повний список товарів який відкриваємо у постачальника має
      // бути з фото" (2026-11-10) — same thumbnail-per-product lookup every
      // other product list in this service already does.
      const photoUrlByProductId = await this.photoUrlsByProductId(tx, identity, [...new Set(links.map((l) => l.product.id))]);

      // "нотатки до товару/постачальника... видимий усій команді" (2026-11-10)
      const noteBySupplierId = await this.notesByEntityId(tx, 'Supplier', supplierIds);

      // "правка ціни щоб було тільки через підтвердження в основній erp"
      // (2026-11-10) — surfaced per (supplier, product) pair here too, same
      // shape `getProductDetail`'s own `pendingProposalBySupplierId` uses,
      // so SupplierSheet's product rows can show/propose a price without a
      // detour through the product's own card (2026-11-11).
      const pendingProposals = await tx.sourcingPriceProposal.findMany({
        where: { supplierId: { in: supplierIds }, status: 'PENDING' },
        select: { productId: true, supplierId: true, proposedPriceEur: true, note: true },
      });
      const pendingProposalByKey = new Map(pendingProposals.map((p) => [`${p.supplierId}:${p.productId}`, p]));

      const linksBySupplierId = new Map<string, typeof links>();
      for (const link of links) {
        const list = linksBySupplierId.get(link.supplierId) ?? [];
        list.push(link);
        linksBySupplierId.set(link.supplierId, list);
      }

      const items = supplierRows.map((s) => ({
        id: s.id,
        name: s.name,
        phone: s.phone,
        email: s.email,
        note: noteBySupplierId.get(s.id)?.note ?? null,
        products: (linksBySupplierId.get(s.id) ?? []).map((link) => {
          const pending = pendingProposalByKey.get(`${s.id}:${link.product.id}`);
          return {
            id: link.product.id,
            article: link.product.article,
            name: link.product.name,
            photoUrl: photoUrlByProductId.get(link.product.id) ?? null,
            ourPrice: priceNumber(link.price),
            supplierOfferedPrice: priceNumber(link.supplierOfferedPrice),
            pendingProposal: pending ? { proposedPriceEur: Number(pending.proposedPriceEur), note: pending.note } : null,
          };
        }),
      }));

      return { items, total, page, pageSize: APP_PAGE_SIZE, hasMore: (page + 1) * APP_PAGE_SIZE < total };
    });
  }

  async getCandidates(identity: ResolvedSourcingIdentity, categoryId?: string, region?: string) {
    const candidates = await this.prisma.runInTenantTransaction(tenantCtx(identity), (tx) =>
      tx.sourcingCandidateSupplier.findMany({
        where: {
          deletedAt: null,
          ...(categoryId ? { categoryId } : {}),
          ...(region ? { region } : {}),
        },
        include: { outreach: true, category: { select: { id: true, name: true } } },
        orderBy: [{ category: { sortOrder: 'asc' } }, { name: 'asc' }],
      }),
    );
    return candidates.map((c) => ({
      id: c.id,
      name: c.name,
      region: c.region,
      location: c.location,
      phone: c.phone,
      email: c.email,
      website: c.website,
      whatTheyDo: c.whatTheyDo,
      category: c.category,
      status: c.outreach?.status ?? 'NOT_CONTACTED',
      statusLabel: STATUS_LABELS[c.outreach?.status ?? 'NOT_CONTACTED'],
      lastNote: c.outreach?.lastNote ?? null,
      quotedPriceEur: priceNumber(c.outreach?.quotedPriceEur),
      quotedPriceNote: c.outreach?.quotedPriceNote ?? null,
    }));
  }

  /**
   * "має бути можливість додавати можливих постачальників" (2026-11-10) —
   * the Mini App's form equivalent of the bot's own admin-only
   * "➕ Додати постачальника" text flow (same ADMIN_PERMISSION_KEY check,
   * same two-separate-top-level-creates shape — see
   * SourcingBotService#handlePendingInput's `add_candidate` case for why
   * a nested `outreach: { create }` isn't used).
   */
  async createCandidate(identity: ResolvedSourcingIdentity, dto: CreateCandidateDto) {
    if (!identity.isAdmin) {
      throw new CodedForbiddenException('SOURCING_CANDIDATE_CREATE_FORBIDDEN', 'Only a procurement admin can add a new candidate supplier.');
    }
    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      // `as any` on both creates — same as SourcingBotService's own
      // add_candidate flow: the tenant-scoping extension auto-stamps
      // `companyId` onto the entry-point row of a top-level create, which
      // Prisma's generated input type doesn't reflect as optional.
      const candidate = await tx.sourcingCandidateSupplier.create({
        data: {
          categoryId: dto.categoryId,
          name: dto.name,
          region: dto.region ?? null,
          location: dto.location ?? null,
          phone: dto.phone ?? null,
          email: dto.email ?? null,
          website: dto.website ?? null,
          whatTheyDo: dto.whatTheyDo ?? null,
          source: 'user_added',
        } as any,
      });
      await tx.sourcingOutreach.create({ data: { candidateSupplierId: candidate.id, status: 'NOT_CONTACTED' } as any });
      return { id: candidate.id };
    });
  }

  /**
   * "правка ціни щоб було тільки через підтвердження в основній erp"
   * (2026-11-10) — this method's ENTIRE job is to record the proposal.
   * It never writes `ProductSupplier.price` itself — that only happens
   * when a human approves it in the main ERP (see
   * `PriceProposalsService#approve` in the procurement module). Same
   * admin-only gate as `createCandidate` — proposing a price change is a
   * procurement-staff action, not a plain-read one.
   */
  async createPriceProposal(identity: ResolvedSourcingIdentity, productId: string, supplierId: string, proposedPriceEur: number, note: string | undefined) {
    if (!identity.isAdmin) {
      throw new CodedForbiddenException('SOURCING_PRICE_PROPOSAL_FORBIDDEN', 'Only a procurement admin can propose a price change.');
    }
    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const proposal = await tx.sourcingPriceProposal.create({
        data: { productId, supplierId, proposedPriceEur, note: note ?? null, proposedByUserId: identity.userId } as any,
      });
      return { id: proposal.id, status: proposal.status };
    });
  }

  /** Same writes as the bot's setstatus/note/quote_price+quote_note flows — see SourcingBotService's own comments for why a plain note edit does NOT stamp contactedByUserId/contactedAt but a status change or a quote does. */
  async updateOutreach(identity: ResolvedSourcingIdentity, candidateId: string, dto: UpdateOutreachDto) {
    const data: Record<string, unknown> = {};
    if (dto.status !== undefined) {
      data.status = dto.status;
      data.contactedByUserId = identity.userId;
      data.contactedAt = new Date();
    }
    if (dto.note !== undefined) data.lastNote = dto.note;
    if (dto.quotedPriceEur !== undefined) {
      data.quotedPriceEur = dto.quotedPriceEur;
      data.status = data.status ?? 'QUOTE_RECEIVED';
      data.contactedByUserId = identity.userId;
      data.contactedAt = new Date();
    }
    if (dto.quotedPriceNote !== undefined) data.quotedPriceNote = dto.quotedPriceNote;

    await this.prisma.runInTenantTransaction(tenantCtx(identity), (tx) =>
      tx.sourcingOutreach.update({
        where: { companyId_candidateSupplierId: { companyId: identity.companyId, candidateSupplierId: candidateId } },
        data,
      }),
    );
    return { updated: true };
  }

  async getStatusOverview(identity: ResolvedSourcingIdentity) {
    const candidates = await this.prisma.runInTenantTransaction(tenantCtx(identity), (tx) =>
      tx.sourcingCandidateSupplier.findMany({
        where: { deletedAt: null },
        include: { outreach: true, category: { select: { name: true } } },
        orderBy: [{ category: { sortOrder: 'asc' } }, { name: 'asc' }],
      }),
    );
    const counts: Record<string, number> = {};
    for (const status of Object.keys(STATUS_LABELS)) counts[status] = 0;
    for (const c of candidates) {
      const status = c.outreach?.status ?? 'NOT_CONTACTED';
      counts[status] = (counts[status] ?? 0) + 1;
    }
    return {
      counts,
      items: candidates.map((c) => ({
        id: c.id,
        name: c.name,
        categoryName: c.category.name,
        status: c.outreach?.status ?? 'NOT_CONTACTED',
        statusLabel: STATUS_LABELS[c.outreach?.status ?? 'NOT_CONTACTED'],
      })),
    };
  }

  /**
   * "додай можливість перекладу назв товарів на українську" (2026-11-10)
   * — most product names in this catalog are German (imported from a
   * German supplier, see expand-sourcing-catalog.ts), so an on-demand,
   * per-name translate button is far more useful than nothing. Resolves
   * the company's OWN configured provider/key (`AiSettingsService#getProvider`
   * + `getEffectiveApiKey` — same pair `AiService#resolveProvider` uses in
   * the main ERP), not hardcoded Gemini: a company that switched to
   * DeepSeek has a DeepSeek key, not a Gemini one, and there is no
   * platform-wide DeepSeek fallback (see `getEffectiveApiKey`'s own
   * comment) — hardcoding Gemini here silently failed for exactly that
   * company ("переклад не працює", 2026-11-10 follow-up) since
   * `AI_PLATFORM_API_KEY` was never actually configured in this
   * environment either. Deliberately injects `AiSettingsService`/
   * `GeminiAdapter`/`DeepSeekAdapter` directly here rather than importing
   * the full `AiModule`, which transitively pulls in Bom/Sales/Inventory/
   * Hr/Reports (its tool registry's dependencies) — exactly the kind of
   * heavy, unrelated coupling this standalone process's isolation is
   * meant to avoid (see sourcing-bot.module.ts's own header comment).
   * Deliberately skips `AiActionsService`'s quota/usage-logging (that
   * machinery needs the tool registry too) — a single short product-name
   * translation is negligible token volume next to the chat
   * assistant/invoice-OCR features that system actually guards against.
   */
  /**
   * Shared provider/key resolution (2026-11-11 extraction — `translateName`
   * had this inline; the new outreach-letter generator below needs the
   * identical resolution, so it's now a single place instead of two). See
   * `translateName`'s own history: `AiSettingsService` reads `prisma.tenant`
   * directly, which throws "No tenant context available" unless called
   * from inside an active `runInTenantTransaction` scope.
   */
  /** Public since 2026-12-07 so `SourcingAssistantService` resolves the provider through the SAME path, rather than growing a second copy of the tenant-scope dance this comment describes. */
  async resolveAiAdapter(
    identity: ResolvedSourcingIdentity,
  ): Promise<{ adapter: GeminiAdapter | DeepSeekAdapter | ClaudeAdapter; apiKey: string; contextText: string }> {
    // contextText comes back from the SAME transaction (2026-12-07): the
    // assistant needs it on every question, and AiSettingsService reads
    // prisma.tenant, so fetching it separately would mean a second
    // runInTenantTransaction for one short string.
    const { provider, apiKey, contextText } = await this.prisma.runInTenantTransaction(tenantCtx(identity), async () => ({
      provider: await this.aiSettingsService.getProvider(identity.companyId),
      apiKey: await this.aiSettingsService.getEffectiveApiKey(identity.companyId),
      contextText: await this.aiSettingsService.getContextText(identity.companyId),
    }));
    const adapter = provider === 'claude' ? this.claudeAdapter : provider === 'deepseek' ? this.deepSeekAdapter : this.geminiAdapter;
    return { adapter, apiKey, contextText };
  }

  async translateName(identity: ResolvedSourcingIdentity, text: string): Promise<{ translated: string }> {
    const { adapter, apiKey } = await this.resolveAiAdapter(identity);
    const prompt =
      'Переклади цю технічну назву деталі/товару українською мовою. ' +
      'Поверни ТІЛЬКИ переклад, без пояснень і без лапок. ' +
      'Якщо це вже українською — поверни без змін. ' +
      'Збережи числа, артикули та розміри як є.\n\n' +
      text;
    try {
      const result = await adapter.generateContent([{ role: 'user', parts: [{ text: prompt }] }], apiKey);
      const translated = result.message.parts.find((p) => p.text !== undefined)?.text?.trim();
      if (!translated) throw new CodedBadRequestException('SOURCING_TRANSLATE_EMPTY', 'Переклад не вдався — порожня відповідь.');
      return { translated };
    } catch (err) {
      if (err instanceof AiProviderException) {
        throw new CodedBadRequestException('SOURCING_TRANSLATE_FAILED', err.message);
      }
      throw err;
    }
  }

  /**
   * "формує пдф файл не так як заявка на прорахунок постачальникам"
   * (2026-11-11) — the first version of this PDF was a plain photo grid;
   * it now matches the company's own real "Заявка на прорахунок" document
   * (`PurchaseRequestRendererService`) visually — same header/parties/
   * numbered-table/footer skeleton, via its own dedicated
   * `OutreachLetterRendererService` (see that file's own header comment
   * for why it's a fork, not a shared import). Photos are presigned URLs
   * (`photoUrlsByProductId`, the same helper every list in this file
   * already uses), not embedded bytes — `renderHtmlToPdf`'s Chromium page
   * has no network restriction, so it fetches them live, same as
   * `PurchaseRequestRendererService`'s own `photoUrl` field.
   *
   * "не додає вкладені до товару файли пдф" (2026-11-11 follow-up) — the
   * table alone wasn't the whole ask; each product's own attached PDF
   * (drawing) is merged in after the table pages, same real `pdf-lib`
   * page-copy technique `PurchaseRequestPdfService#mergeAttachments`
   * already uses for the exact same document family — not shared as a
   * common util (same rationale that file's own header gives: small
   * enough, and this caller's shape — `items` already filtered to
   * PDF-only — differs).
   */
  private async renderAndMergeCandidatePdf(
    tx: TenantPrismaClient,
    identity: ResolvedSourcingIdentity,
    categoryName: string,
    supplierName: string,
    items: CandidateOutreachItem[],
    fromNameOverride?: string,
  ): Promise<Buffer> {
    const trimmedOverride = fromNameOverride?.trim();
    // "поле від кого зараз [неправильне] ... вносити вручну перед
    // генеруванням" (2026-11-11) — the company lookup is now only a
    // FALLBACK for when the admin leaves the field blank, not skipped
    // entirely when an override is given (cheap enough either way not to
    // bother branching the query itself).
    const [company, photoUrlByProductId] = await Promise.all([
      tx.company.findUnique({ where: { id: identity.companyId }, select: { name: true } }),
      this.photoUrlsByProductId(tx, identity, items.map((p) => p.id)),
    ]);
    const html = this.outreachLetterRenderer.renderHtml({
      categoryName,
      createdAt: new Date(),
      fromName: trimmedOverride || company?.name || '',
      supplierName,
      items: items.map((p) => ({ article: p.article, name: p.name, photoUrl: photoUrlByProductId.get(p.id) ?? null })),
    });
    const mainPdfBytes = await renderHtmlToPdf(html, 180_000);

    const merged = await PDFDocument.create();
    const mainDoc = await PDFDocument.load(mainPdfBytes);
    for (const page of await merged.copyPages(mainDoc, mainDoc.getPageIndices())) merged.addPage(page);

    let mergedCount = 0;
    let failedCount = 0;
    for (const item of items) {
      for (const fileId of item.pdfFileIds) {
        try {
          // "так і не додає ... файли пдф" (2026-11-11) — `item.pdfFileIds`
          // was already picked by filename extension (see
          // `candidateOutreachItems`'s own comment on why, not by
          // mimeType), so no second mimeType gate here either —
          // `PDFDocument.load` below is itself the real validity check,
          // and the catch below is what actually protects against a
          // non-PDF slipping through.
          const { bytes } = await this.filesService.getFileAssetBytes(identity, fileId);
          const source = await PDFDocument.load(bytes);
          for (const page of await merged.copyPages(source, source.getPageIndices())) merged.addPage(page);
          mergedCount++;
        } catch (err) {
          // One unreadable/corrupt attachment must not break the whole
          // letter — same "skip, don't abort" rule `mergeAttachments`
          // follows. LOGGED though (2026-11-11 — a prior version swallowed
          // this silently, which is exactly why "так і не додало" took
          // three rounds to actually diagnose instead of one).
          failedCount++;
          this.logger.warn(`Outreach letter: failed to merge product ${item.id}'s attachment ${fileId}: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
        }
      }
    }
    this.logger.log(`Outreach letter: merged ${mergedCount}/${mergedCount + failedCount} product attachment(s) for ${items.length} item(s).`);
    return Buffer.from(await merged.save());
  }

  /**
   * "ті товари в яких пдф файла немає не потрібно додавати в запит на
   * прорахунок" (2026-11-11) — a product only belongs in this letter if it
   * actually HAS a PDF (`PRODUCT_DOCUMENT`) attached, since that file is
   * merged into the final document; a product with no drawing has nothing
   * to send the candidate besides a photo, which isn't enough on its own
   * for a quote request. One batched `listForEntities` call for the whole
   * category rather than one per product.
   *
   * "так і не додає ... файли пдф з кресленнями" (2026-11-11 follow-up) —
   * the first version filtered by `mimeType === 'application/pdf'`, which
   * silently matched nothing for real uploads whose stored mimeType isn't
   * that exact literal string. Matches by FILENAME EXTENSION instead, the
   * same `/\.pdf$/i` test `findModelAndDocuments` above already uses (and
   * already proven correct — it's what powers ProductSheet's own
   * "Документи" section), not mimeType sniffing.
   *
   * "в категорії метизи не потрібно додавати деталі тільки з кресленнями"
   * (2026-11-12) — standard fasteners never get a drawing, so `requirePdf`
   * lets `FASTENER_CATEGORY_CODE` skip the gate entirely: every product in
   * that category qualifies regardless of attachments (any PDF it DOES
   * happen to have is still merged in, just not required).
   */
  private async candidateOutreachItems(
    identity: ResolvedSourcingIdentity,
    products: Array<{ id: string; article: string; name: string }>,
    requirePdf: boolean,
  ): Promise<CandidateOutreachItem[]> {
    if (products.length === 0) return [];
    const filesByProductId = await this.filesService.listForEntities(identity, 'Product', products.map((p) => p.id), ['PRODUCT_DOCUMENT']);
    const items: CandidateOutreachItem[] = [];
    for (const p of products) {
      const allDocs = filesByProductId[p.id] ?? [];
      const pdfFileIds = allDocs.filter((f) => /\.pdf$/i.test(f.originalName)).map((f) => f.id);
      if (pdfFileIds.length > 0 || !requirePdf) {
        items.push({ ...p, pdfFileIds });
      } else if (allDocs.length > 0) {
        this.logger.debug(`Outreach letter: product ${p.id} (${p.article}) has ${allDocs.length} PRODUCT_DOCUMENT file(s) but none end in .pdf: ${allDocs.map((f) => f.originalName).join(', ')}`);
      }
    }
    this.logger.log(`Outreach letter: ${items.length}/${products.length} product(s) qualified (${requirePdf ? 'have a .pdf among their documents' : 'PDF not required for this category'}).`);
    return items;
  }

  /**
   * "сформувати листа ... привітання і запит на співпрацю з проханням
   * прорахувати деталі" (2026-11-11) — admin-only (same gate as
   * createCandidate/createPriceProposal: this reaches out to an outside
   * party on the company's behalf). `sendOutreachLetterEmail` below still
   * independently regenerates+remerges its OWN PDF rather than reusing
   * this one (stateless, nothing to invalidate if the category's products
   * change between the two calls) — but THIS method's own PDF is now
   * persisted as a real `FileAsset` ("неможливо скачати", 2026-11-11 real
   * incident: a client-only `blob:` URL built from base64 turned out to be
   * undownloadable inside Telegram's own WebView — every OTHER document in
   * this Mini App is a real presigned R2 URL, which downloads/previews
   * fine; this now matches that, instead of being the one exception).
   */
  async generateOutreachLetter(identity: ResolvedSourcingIdentity, candidateId: string, fromNameOverride?: string) {
    if (!identity.isAdmin) {
      throw new CodedForbiddenException('SOURCING_OUTREACH_LETTER_FORBIDDEN', 'Only a procurement admin can generate an outreach letter.');
    }
    const { candidate, items } = await this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const candidate = await tx.sourcingCandidateSupplier.findUnique({
        where: { id: candidateId },
        include: { category: { select: { id: true, name: true, code: true } } },
      });
      if (!candidate) return { candidate: null, items: [] };
      const products = await tx.product.findMany({
        where: { sourcingCategoryId: candidate.categoryId, deletedAt: null },
        orderBy: { article: 'asc' },
        select: { id: true, article: true, name: true },
      });
      const items = await this.candidateOutreachItems(identity, products, candidate.category.code !== FASTENER_CATEGORY_CODE);
      return { candidate, items };
    });
    if (!candidate) throw new CodedNotFoundException('SOURCING_CANDIDATE_NOT_FOUND', 'Candidate supplier not found.');
    if (items.length === 0) {
      const message = candidate.category.code === FASTENER_CATEGORY_CODE
        ? 'У цій категорії ще немає жодного товару.'
        : 'Жоден товар цієї категорії не має доданого PDF-файла.';
      throw new CodedBadRequestException('SOURCING_OUTREACH_LETTER_NO_PRODUCTS', message);
    }

    const { adapter, apiKey } = await this.resolveAiAdapter(identity);
    const prompt =
      `Напиши короткий діловий лист-звернення до потенційного постачальника "${candidate.name}", ` +
      `який імовірно виготовляє деталі напрямку "${candidate.category.name}"` +
      (candidate.whatTheyDo ? ` (${candidate.whatTheyDo})` : '') +
      '. ' +
      'Лист має містити: привітання, коротку пропозицію співпраці, прохання порахувати вартість деталей зі списку у прикріпленому PDF-файлі. ' +
      'Пиши українською, ввічливо і по-діловому, без зайвої води. ' +
      'НЕ використовуй символ довгого тире (—) ніде в тексті — лише звичайний дефіс або без нього. ' +
      'Не додавай підпис чи контакти в кінці листа. ' +
      'Поверни лише текст листа, без заголовків і пояснень.';

    let generatedText: string;
    try {
      const result = await adapter.generateContent([{ role: 'user', parts: [{ text: prompt }] }], apiKey);
      const translated = result.message.parts.find((p) => p.text !== undefined)?.text?.trim();
      if (!translated) throw new CodedBadRequestException('SOURCING_OUTREACH_LETTER_EMPTY', 'Не вдалося згенерувати текст листа.');
      generatedText = translated;
    } catch (err) {
      if (err instanceof AiProviderException) {
        throw new CodedBadRequestException('SOURCING_OUTREACH_LETTER_FAILED', err.message);
      }
      throw err;
    }

    const pdfFilename = `rfq-${candidate.category.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.pdf`;
    const pdfUrl = await this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const pdfBuffer = await this.renderAndMergeCandidatePdf(tx, identity, candidate.category.name, candidate.name, items, fromNameOverride);
      const { fileAssetId } = await this.filesService.storeGeneratedAsset({
        companyId: identity.companyId,
        actorUserId: identity.userId,
        domain: 'SOURCING_OUTREACH_LETTER',
        entityType: 'SourcingCandidateSupplier',
        entityId: candidateId,
        originalName: pdfFilename,
        mimeType: 'application/pdf',
        bytes: pdfBuffer,
      });
      const { downloadUrl } = await this.filesService.getDownloadUrl(identity, fileAssetId);
      return downloadUrl;
    });

    return {
      text: generatedText,
      pdfUrl,
      pdfFilename,
      productCount: items.length,
      candidateEmail: candidate.email,
      candidatePhone: candidate.phone,
    };
  }

  /** Sends the reviewed text + a freshly-regenerated, freshly-remerged PDF via SMTP (see `EmailService#send`'s own comment on the new `attachments` param). */
  async sendOutreachLetterEmail(identity: ResolvedSourcingIdentity, candidateId: string, text: string, fromNameOverride?: string): Promise<{ sent: boolean }> {
    if (!identity.isAdmin) {
      throw new CodedForbiddenException('SOURCING_OUTREACH_LETTER_FORBIDDEN', 'Only a procurement admin can send an outreach letter.');
    }
    const { candidate, items } = await this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const candidate = await tx.sourcingCandidateSupplier.findUnique({
        where: { id: candidateId },
        include: { category: { select: { id: true, name: true, code: true } } },
      });
      if (!candidate) return { candidate: null, items: [] };
      const products = await tx.product.findMany({
        where: { sourcingCategoryId: candidate.categoryId, deletedAt: null },
        orderBy: { article: 'asc' },
        select: { id: true, article: true, name: true },
      });
      const items = await this.candidateOutreachItems(identity, products, candidate.category.code !== FASTENER_CATEGORY_CODE);
      return { candidate, items };
    });
    if (!candidate) throw new CodedNotFoundException('SOURCING_CANDIDATE_NOT_FOUND', 'Candidate supplier not found.');
    if (!candidate.email) {
      throw new CodedBadRequestException('SOURCING_OUTREACH_LETTER_NO_EMAIL', 'У цього постачальника не вказано email.');
    }
    if (items.length === 0) {
      const message = candidate.category.code === FASTENER_CATEGORY_CODE
        ? 'У цій категорії ще немає жодного товару.'
        : 'Жоден товар цієї категорії не має доданого PDF-файла.';
      throw new CodedBadRequestException('SOURCING_OUTREACH_LETTER_NO_PRODUCTS', message);
    }

    const pdfBuffer = await this.prisma.runInTenantTransaction(tenantCtx(identity), (tx) =>
      this.renderAndMergeCandidatePdf(tx, identity, candidate.category.name, candidate.name, items, fromNameOverride),
    );
    const filename = `rfq-${candidate.category.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.pdf`;
    return this.emailService.send(candidate.email, `Запит на прорахунок - ${candidate.category.name}`, text, [
      { filename, content: pdfBuffer, contentType: 'application/pdf' },
    ]);
  }

  // ======================================================= Замовлення =====

  /**
   * The order book for the Mini App's «Замовлення» tab (2026-12-15 —
   * "зроби в веб додатку телеграм вкладку замовлення").
   *
   * Gated on `customer-orders:read`, the same key the ERP's own order
   * list uses. The catalogue endpoints around it are open to every paired
   * user because a catalogue is not sensitive; an order book carries
   * клієнт, строки and ціну продажу, so it follows its screen's rule
   * instead. (`salePrice` itself sits behind that same key in the ERP —
   * only the PROFIT report needs `customer-orders:view-profit`.)
   */
  async getOrders(identity: ResolvedSourcingIdentity) {
    this.assertCanReadOrders(identity);

    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const orders = await tx.customerOrder.findMany({
        where: {
          /*
           * This is a list of work still ahead (2026-12-15 — "там не має
           * бути готових замовлень та замовлень з клієнтом тест").
           *
           * COMPLETED and CANCELLED are both terminal: a finished order
           * is not something anyone opens a phone to check on, and on
           * this book they are a quarter of the rows. CANCELLED is
           * excluded on the same reasoning even though it was not named
           * — an abandoned order in a "what ships next" list is noise of
           * exactly the same kind.
           */
          status: { notIn: ['COMPLETED', 'CANCELLED'] },
          /*
           * EXACT match, not `contains` — "TEST" is this installation's
           * scratch client (3 orders, all NEW, all with made-up
           * names like "Вікно3600х400шт"), but a real customer could
           * perfectly well be called "Testa GmbH", and a substring rule
           * would silently hide their orders one day.
           */
          // `mode: 'insensitive'` is not accepted inside a nested NOT by
          // this Prisma version, so the comparison is spelled out instead
          // of being quietly dropped — which is what writing it the other
          // way would have done.
          NOT: { clientName: { equals: TEST_CLIENT_NAME, mode: 'insensitive' } },
        },
        select: {
          id: true,
          orderNumber: true,
          clientName: true,
          status: true,
          priority: true,
          salePrice: true,
          plannedShipmentAt: true,
          items: { select: { id: true, qty: true } },
        },
      });
      if (orders.length === 0) return { orders: [] };

      /*
       * The REAL ship date when one exists, the planned one otherwise.
       *
       * Measured on the live book: `plannedShipmentAt` is filled on 8 of
       * 12 orders, an actual shipment exists on 3 — and where both
       * exist they disagree (441835: planned 04.12, shipped 15.12).
       * Showing only the plan would make a shipped order look pending;
       * showing only the fact would leave most rows blank. `shipped`
       * tells the UI which of the two it is looking at, so the screen can
       * say «відвантажено» rather than implying a promise was kept.
       */
      const shipDates = await tx.shipment.groupBy({
        by: ['customerOrderId'],
        where: { customerOrderId: { in: orders.map((o) => o.id) } },
        _min: { shipDate: true },
      });
      const actualByOrderId = new Map(shipDates.map((row) => [row.customerOrderId, row._min.shipDate]));

      const progress = await this.productionProgressByOrderId(
        tx,
        orders.map((o) => ({ id: o.id, items: o.items })),
      );

      const rows = orders.map((order) =>
        this.orderSummary(order, actualByOrderId.get(order.id) ?? null, progress.get(order.id) ?? null, order.items.length),
      );

      /*
       * Soonest first ("вгорі те що відвантажиться швидше"), undated last.
       *
       * Sorted here rather than in SQL because the key is the effective
       * date — the real shipment where one exists, the plan otherwise —
       * and that is only known after the shipment lookup above. An
       * `ORDER BY plannedShipmentAt` would put an order that shipped
       * eleven days late in the wrong place (441835: planned 04.12,
       * shipped 15.12).
       */
      rows.sort((a, b) => {
        if (a.effectiveShipAt === b.effectiveShipAt) return 0;
        if (a.effectiveShipAt === null) return 1;
        if (b.effectiveShipAt === null) return -1;
        return a.effectiveShipAt - b.effectiveShipAt;
      });

      return { orders: rows.map(({ effectiveShipAt, ...row }) => row) };
    });
  }

  /**
   * One order with its lines — assembly photo, article, name and the
   * quantity THIS order needs. Each line links on to the existing «виріб»
   * screen, which already draws the specification.
   *
   * Returns the FULL summary, not just the number (2026-12-16 — "коли
   * відкриваємо замовлення щоб було зрозуміло що ці вироби входять до
   * замовлення"). The screen opens on a list of assemblies that look
   * exactly like the catalogue's, so it now leads with the same card that
   * was tapped to get here — which needs the same ship date, price and
   * progress the list screen shows.
   */
  async getOrderItems(identity: ResolvedSourcingIdentity, orderId: string) {
    this.assertCanReadOrders(identity);

    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const order = await tx.customerOrder.findUnique({
        where: { id: orderId },
        select: { id: true, orderNumber: true, clientName: true, status: true, priority: true, salePrice: true, plannedShipmentAt: true },
      });
      if (!order) throw new CodedNotFoundException('SOURCING_ORDER_NOT_FOUND', 'Замовлення не знайдено.');

      const items = await tx.customerOrderItem.findMany({
        where: { customerOrderId: orderId },
        select: { id: true, qty: true, assemblyId: true, assembly: { select: { id: true, name: true, article: true, _count: { select: { components: true } } } } },
      });
      const photoUrlByAssemblyId = await this.photoUrlsByEntityId(tx, identity, 'Assembly', 'ASSEMBLY_PHOTO', items.map((i) => i.assemblyId));

      // The same two lookups the list screen makes, narrowed to this one
      // order. Both are needed by `orderSummary` and neither can be
      // derived from the order row alone.
      const shipment = await tx.shipment.aggregate({ where: { customerOrderId: orderId }, _min: { shipDate: true } });
      const progress = await this.productionProgressByOrderId(tx, [{ id: order.id, items }]);

      const { effectiveShipAt, ...summary } = this.orderSummary(
        order,
        shipment._min.shipDate ?? null,
        progress.get(order.id) ?? null,
        items.length,
      );
      void effectiveShipAt; // a sort key for the list; one order has nothing to sort against

      return {
        ...summary,
        items: items.map((item) => ({
          id: item.id,
          // The assembly id, not the line id — this is what the «виріб»
          // screen the row opens is keyed by.
          assemblyId: item.assemblyId,
          article: item.assembly.article ?? null,
          name: item.assembly.name,
          qty: Number(item.qty),
          photoUrl: photoUrlByAssemblyId.get(item.assemblyId) ?? null,
          componentCount: item.assembly._count.components,
        })),
      };
    });
  }

  /**
   * The order summary BOTH order screens render, written once.
   *
   * The list draws it as a tappable card and the detail screen now draws
   * the very same card as its header, so a figure that disagreed between
   * the two would be read as the order changing while you opened it. The
   * sort key rides along because only the list has anything to sort.
   */
  private orderSummary(
    order: {
      id: string;
      orderNumber: string | null;
      clientName: string;
      status: string;
      priority: string;
      salePrice: unknown;
      plannedShipmentAt: Date | null;
    },
    actualShipDate: Date | null,
    percentComplete: number | null,
    itemCount: number,
  ) {
    // The REAL ship date where one exists, the plan otherwise — see the
    // shipment lookup in `getOrders` for why both are needed.
    const effective = actualShipDate ?? order.plannedShipmentAt;
    return {
      id: order.id,
      number: (order.orderNumber ?? '').trim() || '(без номера)',
      client: order.clientName,
      status: order.status,
      priority: order.priority,
      salePrice: order.salePrice === null ? null : Number(order.salePrice),
      shipDate: effective?.toISOString().slice(0, 10) ?? null,
      shipped: actualShipDate !== null,
      percentComplete,
      itemCount,
      /** Sort key only, stripped before the list is returned — the EFFECTIVE date, so an order that really shipped sorts by when it shipped rather than when somebody once planned it to. */
      effectiveShipAt: effective?.getTime() ?? null,
    };
  }

  /**
   * The warehouse at cost, grouped, for the Mini App (2026-12-19 —
   * "додай також можливість відображати у вебдодатку телеграм
   * собівартість складу з списком").
   *
   * Reimplemented here rather than imported from `StockCostService`:
   * this runs in the standalone sourcing-bot process, whose module tree
   * deliberately excludes the main ERP's services (see
   * `SourcingBotModule`). What must not drift is the RULE, so it is
   * spelled out — cost is `sellPriceEur`, the one basis every valuation
   * in this app uses, and a product with no price is listed and flagged
   * rather than silently counted as free.
   */
  async getStockCost(identity: ResolvedSourcingIdentity, groupBy: 'group' | 'supplier' = 'group') {
    if (!identity.permissions.has('reports:valuation')) {
      throw new CodedForbiddenException('SOURCING_STOCK_COST_FORBIDDEN', 'Немає доступу до собівартості складу.');
    }

    return this.prisma.runInTenantTransaction(tenantCtx(identity), async (tx) => {
      const products = await tx.product.findMany({
        where: { deletedAt: null, qty: { gt: 0 } },
        select: {
          id: true,
          article: true,
          name: true,
          nameUk: true,
          qty: true,
          sellPriceEur: true,
          stockGroup: { select: { id: true, name: true, position: true } },
          unit: { select: { name: true } },
          suppliers: { select: { price: true, isDefault: true, supplier: { select: { id: true, name: true } } } },
        },
      });

      const photoUrlByProductId = await this.photoUrlsByProductId(tx, identity, products.map((p) => p.id));

      const buckets = new Map<string, { key: string; name: string; position: number; items: Array<Record<string, unknown>> }>();
      for (const p of products) {
        const unitCost = Number(p.sellPriceEur ?? 0);
        const qty = Number(p.qty);
        /*
         * One bucket per product, never two: listing a part under both
         * of its suppliers would count its money twice. 240 of the 251
         * in stock have a single supplier anyway; where there are two,
         * the one marked default wins and otherwise the cheaper offer —
         * the one we would actually buy at. Same rule as the web
         * report, deliberately.
         */
        const chosenSupplier =
          p.suppliers.find((x) => x.isDefault) ??
          [...p.suppliers].sort((a, z) => Number(a.price ?? Infinity) - Number(z.price ?? Infinity))[0];
        const lens =
          groupBy === 'supplier'
            ? { key: chosenSupplier?.supplier.id ?? 'none', name: chosenSupplier?.supplier.name ?? 'Без постачальника', position: 0 }
            : { key: p.stockGroup?.id ?? 'none', name: p.stockGroup?.name ?? 'Без групи', position: p.stockGroup?.position ?? 9999 };
        const key = lens.key;
        const bucket = buckets.get(key) ?? { key, name: lens.name, position: lens.position, items: [] };
        bucket.items.push({
          productId: p.id,
          article: p.article,
          name: p.nameUk ?? p.name,
          unit: p.unit?.name ?? null,
          photoUrl: photoUrlByProductId.get(p.id) ?? null,
          qty,
          unitCost,
          cost: qty * unitCost,
          missingPrice: unitCost === 0,
        });
        buckets.set(key, bucket);
      }

      const groups = [...buckets.values()]
        .map((b) => ({
          key: b.key,
          name: b.name,
          itemCount: b.items.length,
          missingPriceCount: b.items.filter((i) => i.missingPrice).length,
          totalCost: round2(b.items.reduce((sum, i) => sum + (i.cost as number), 0)),
          items: b.items.sort((a, z) => (z.cost as number) - (a.cost as number)),
        }))
        .sort((a, z) => z.totalCost - a.totalCost);

      return { groups, totalCost: round2(groups.reduce((sum, g) => sum + g.totalCost, 0)) };
    });
  }

  /**
   * The same printed sheet the web report produces, delivered somewhere a
   * phone can actually use it (2026-12-27 — "зроби можливість друкувати
   * пдф оцінку складу в додатку телеграм").
   *
   * Sent as a Telegram DOCUMENT into the person's own chat with the bot,
   * NOT returned down this request. A Mini App runs inside Telegram's
   * webview, which has no download manager and no print dialog — a blob
   * URL there leads nowhere on iOS, which is the platform this is opened
   * on. A document in the chat is a real file: it previews on tap, and
   * from there the system share sheet offers Print, Save to Files and
   * Forward. It is also how this bot already delivers every other PDF it
   * produces.
   *
   * `renderStockCostHtml` is IMPORTED rather than reimplemented. Unlike
   * the valuation above — a service this standalone process deliberately
   * cannot reach — the template is a pure function with no DI, and the
   * one thing that must never drift between the web sheet and this one
   * is what the paper looks like.
   */
  async sendStockCostPdf(
    identity: ResolvedSourcingIdentity,
    input: { groupBy: 'group' | 'supplier'; productIds?: string[] },
  ): Promise<{ sent: boolean; filename: string; groupCount: number; itemCount: number; totalCost: number }> {
    // No permission check here on purpose: `getStockCost` below is the
    // thing that discloses the valuation and it already enforces
    // `reports:valuation`, so there is exactly one gate to keep right.
    const full = await this.getStockCost(identity, input.groupBy);

    /*
     * Selection by PRODUCT id, the same model the web report uses — a
     * group checkbox there just toggles its products. `undefined` means
     * the whole warehouse, so the plain "print everything" case sends no
     * list at all rather than enumerating 251 ids over mobile data.
     */
    const wanted = input.productIds?.length ? new Set(input.productIds) : null;
    const groups = full.groups
      .map((g) => {
        const items = (g.items as unknown as StockCostPrintItemRow[]).filter((i) => !wanted || wanted.has(i.productId));
        return {
          name: g.name,
          items: items.map((i) => ({
            article: i.article,
            name: i.name,
            unit: i.unit,
            qty: i.qty,
            unitCost: i.unitCost,
            cost: i.cost,
            missingPrice: i.missingPrice,
          })),
          totalCost: round2(items.reduce((sum, i) => sum + i.cost, 0)),
        };
      })
      // A group emptied by the filter is not printed — an empty heading
      // reads as "this group is worth nothing".
      .filter((g) => g.items.length > 0);

    if (groups.length === 0) {
      throw new CodedBadRequestException(
        'SOURCING_STOCK_COST_PDF_EMPTY',
        'Нічого друкувати — не обрано жодної позиції.',
      );
    }

    const totalCost = round2(groups.reduce((sum, g) => sum + g.totalCost, 0));
    const pdf = await renderHtmlToPdf(
      renderStockCostHtml({
        lens: input.groupBy === 'supplier' ? 'За постачальниками' : 'За групами',
        groups,
        totalCost,
        // Says so on the sheet, so a smaller figure is never taken for
        // the whole warehouse.
        partial: wanted !== null,
      }),
      180_000,
    );

    const filename = `Собівартість-складу-${new Date().toISOString().slice(0, 10)}.pdf`;
    const itemCount = groups.reduce((sum, g) => sum + g.items.length, 0);
    const sent = await this.botApi.sendDocument(
      identity.chatId,
      pdf,
      filename,
      `Склад за собівартістю — ${eurAmount(totalCost)}${wanted ? ' (обрані позиції)' : ''}`,
    );
    if (!sent) {
      // `sendDocument` logs and returns false rather than throwing, so
      // without this the Mini App would show a cheerful "надіслано" for
      // a file that never arrived.
      throw new CodedBadRequestException(
        'SOURCING_STOCK_COST_PDF_SEND_FAILED',
        'Не вдалося надіслати файл у чат. Відкрийте чат із ботом і спробуйте ще раз.',
      );
    }
    this.logger.log(`Stock-cost PDF sent to chat ${identity.chatId}: ${groups.length} group(s), ${itemCount} item(s), ${totalCost} EUR.`);
    return { sent: true, filename, groupCount: groups.length, itemCount, totalCost };
  }

  private assertCanReadOrders(identity: ResolvedSourcingIdentity): void {
    if (!identity.permissions.has('customer-orders:read')) {
      throw new CodedForbiddenException('SOURCING_ORDERS_FORBIDDEN', 'Немає доступу до замовлень клієнтів.');
    }
  }

  /**
   * «% виконання», the same number the ERP's own production plan shows.
   *
   * Reimplemented here rather than imported: this runs in the standalone
   * sourcing-bot process, whose module tree deliberately excludes the
   * main ERP's services (see `SourcingBotModule`). The RULE is what must
   * not drift, so it is spelled out — a unit counts when its labour was
   * confirmed through a ProductionExecution, OR when it has already
   * shipped. The second half exists because of a real order (440172):
   * 16 units reached the customer with no labour confirmed against this
   * order, and a metric reading "% виготовлено" cannot call a unit the
   * customer is holding unfinished.
   */
  private async productionProgressByOrderId(
    tx: TenantPrismaClient,
    orders: Array<{ id: string; items: Array<{ id: string; qty: unknown }> }>,
  ): Promise<Map<string, number | null>> {
    const itemIds = orders.flatMap((o) => o.items.map((i) => i.id));
    if (itemIds.length === 0) return new Map(orders.map((o) => [o.id, null]));

    const batches = await tx.productionOrder.findMany({
      where: { customerOrderItemId: { in: itemIds } },
      select: { id: true, customerOrderItemId: true },
    });
    const batchIdsByItemId = new Map<string, string[]>();
    for (const batch of batches) {
      if (!batch.customerOrderItemId) continue;
      const list = batchIdsByItemId.get(batch.customerOrderItemId) ?? [];
      list.push(batch.id);
      batchIdsByItemId.set(batch.customerOrderItemId, list);
    }

    const readyByBatchId = new Map<string, number>();
    if (batches.length > 0) {
      const grouped = await tx.finishedGood.groupBy({
        by: ['productionOrderId'],
        where: {
          productionOrderId: { in: batches.map((b) => b.id) },
          OR: [{ confirmedByExecutionId: { not: null } }, { status: 'SHIPPED' }],
        },
        _count: { _all: true },
      });
      for (const row of grouped) {
        if (row.productionOrderId) readyByBatchId.set(row.productionOrderId, row._count._all);
      }
    }

    return new Map(
      orders.map((order) => {
        let ordered = 0;
        let ready = 0;
        for (const item of order.items) {
          ordered += Number(item.qty);
          for (const batchId of batchIdsByItemId.get(item.id) ?? []) ready += readyByBatchId.get(batchId) ?? 0;
        }
        return [order.id, ordered > 0 ? Math.min(100, Math.round((ready / ordered) * 100)) : null];
      }),
    );
  }
}

/** Money is compared and printed to the cent; floating point addition is not. */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * What one row of `getStockCost`'s output actually carries. That method
 * builds its buckets as `Record<string, unknown>`, so the print filter
 * needs the shape spelled out — `productId` in particular, which the
 * printed sheet does not show but the selection filters on.
 */
interface StockCostPrintItemRow {
  productId: string;
  article: string;
  name: string;
  unit: string | null;
  qty: number;
  unitCost: number;
  cost: number;
  missingPrice: boolean;
}

/** For the Telegram caption only — the sheet itself formats its own money. */
function eurAmount(n: number): string {
  return `${new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} €`;
}
