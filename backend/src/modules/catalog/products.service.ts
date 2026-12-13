import { Injectable } from '@nestjs/common';
import { CodedConflictException, CodedNotFoundException } from '../../common/api-exceptions';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RequestUser } from '../../common/decorators/current-user.decorator';
import { ProductPriceHistoryService } from './product-price-history.service';
import { AuditService } from '../audit/audit.service';
import { ExchangeRatesService } from '../finance/exchange-rates.service';
import { CreateProductDto, UpdateProductDto } from './dto/create-product.dto';
import { QueryProductsDto } from './dto/query-products.dto';
import { SetProductSuppliersDto } from './dto/product-supplier.dto';

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly exchangeRatesService: ExchangeRatesService,
    private readonly priceHistory: ProductPriceHistoryService,
  ) {}

  async create(user: RequestUser, dto: CreateProductDto) {
    try {
      // "якщо я видалив з каталога і намагаюсь знову додати воно пише що
      // вже є в каталозі а по факту нема" (2026-10-08, real user report):
      // `remove()` below is soft-delete only (Product rows are never
      // hard-removed — keeps order/stock history intact), so the old row
      // still occupies the `uq_products_companyId_article` unique
      // constraint forever. Re-creating with the same article used to hit
      // that constraint and surface a confusing "already exists" error for
      // an article that's genuinely invisible everywhere else — every
      // read path (`query`, `findByArticles`, `findByIds`) already filters
      // `deletedAt: null`. Reviving the existing soft-deleted row (instead
      // of attempting a fresh insert) is the correct fix, not just a
      // workaround for the error: it keeps that product's real order/stock
      // history attached to the SAME id, rather than starting a
      // disconnected new row that happens to share an article string.
      const deleted = await this.prisma.tenant.product.findFirst({
        where: { article: dto.article, deletedAt: { not: null } },
      });
      const product = deleted
        ? await this.prisma.tenant.product.update({ where: { id: deleted.id }, data: { ...(dto as any), deletedAt: null } })
        : await this.prisma.tenant.product.create({
            // Multi-currency module phase 4 (2026-10-29) — defaults to this
            // company's own base currency, not a hardcoded EUR.
            data: { ...dto, currency: dto.currency ?? (await this.exchangeRatesService.getBaseCurrency(user.companyId)) } as any,
          });
      await this.auditService.record({
        companyId: user.companyId,
        actorUserId: user.userId,
        action: deleted ? 'product.restored' : 'product.created',
        entityType: 'Product',
        entityId: product.id,
        after: product,
      });
      return product;
    } catch (err) {
      throw this.translatePrismaError(err, dto.article);
    }
  }

  async findOne(user: RequestUser, id: string) {
    const product = await this.prisma.tenant.product.findUnique({ where: { id } });
    if (!product) throw new CodedNotFoundException('PRODUCT_NOT_FOUND', 'Product not found.');
    return product;
  }

  /**
   * "зроби так що в кталозі товарів показувато до яких специфікацій
   * підвязаний товар" (2026-11-05) — legacy's dropped `usedInAssemblies`
   * column (see product-grid-columns.ts's own header comment for why it
   * was dropped when this backend was built: "no equivalent endpoint...
   * flagged here as a possible future addition"). Every AssemblyComponent
   * row that references this product, one per BOM line (not deduped by
   * assembly — the same product can appear twice in one BOM with different
   * cut dimensions, and each line is its own real usage to show).
   */
  async getUsedInAssemblies(user: RequestUser, productId: string) {
    const rows = await this.prisma.tenant.assemblyComponent.findMany({
      where: { productId },
      include: { assembly: true },
      orderBy: { assembly: { name: 'asc' } },
    });
    return rows.map((r) => ({
      assemblyId: r.assemblyId,
      article: r.assembly.article,
      name: r.assembly.name,
      qtyPerUnit: r.qtyPerUnit,
    }));
  }

  /**
   * Many products in one call by id — avoids an N-request fan-out from a
   * list view that only has `productId`s to resolve into names (e.g. Stock
   * Levels, which shows raw `WarehouseStock.productId` today; see that
   * page's own header comment). Mirrors `FilesService.listForEntities`'s
   * batch shape/reasoning.
   */
  async findByIds(user: RequestUser, ids: string[]) {
    if (ids.length === 0) return [];
    return this.prisma.tenant.product.findMany({ where: { id: { in: ids } } });
  }

  /** `article` is `citext` (case-insensitive) and unique per company, so a plain `in` match already resolves each requested article to at most one real Product — no extra `mode: 'insensitive'` needed, and no risk of returning two rows for one requested article. */
  async findByArticles(user: RequestUser, articles: string[]) {
    if (articles.length === 0) return [];
    return this.prisma.tenant.product.findMany({ where: { article: { in: articles }, deletedAt: null } });
  }

  async query(user: RequestUser, query: QueryProductsDto) {
    const where: Prisma.ProductWhereInput = {};
    if (!query.includeDeleted) where.deletedAt = null;
    if (query.category) where.category = query.category;
    if (query.barcode) where.barcode = query.barcode;

    // Two independent OR-groups (supplier match, search match) combined
    // with AND — flattening both into a single `where.OR` would wrongly
    // turn "matches supplier AND matches search" into "matches supplier OR
    // matches search".
    const andConditions: Prisma.ProductWhereInput[] = [];
    if (query.supplierId) {
      andConditions.push({
        OR: [
          { defaultSupplierId: query.supplierId },
          { suppliers: { some: { supplierId: query.supplierId, isDefault: true } } },
        ],
      });
    }
    if (query.search) {
      andConditions.push({
        OR: [
          { article: { contains: query.search, mode: 'insensitive' } },
          { name: { contains: query.search, mode: 'insensitive' } },
        ],
      });
    }
    if (andConditions.length > 0) where.AND = andConditions;

    const take = query.limit ?? 50;
    const skip = query.offset ?? 0;

    const orderBy: Prisma.ProductOrderByWithRelationInput =
      query.sort === 'newest' ? { createdAt: 'desc' } : { name: 'asc' };

    const [items, total] = await Promise.all([
      this.prisma.tenant.product.findMany({ where, orderBy, take, skip }),
      this.prisma.tenant.product.count({ where }),
    ]);

    // Every linked supplier per row (not just the default one) for the
    // products table's "Постачальники" column, which shows and lets staff
    // edit the full list inline — falls back to the legacy defaultSupplierId
    // (as a single synthetic, price-less entry) only when a product has
    // zero rows in the new join table.
    const supplierRows = await this.prisma.tenant.productSupplier.findMany({
      where: { productId: { in: items.map((p) => p.id) } },
      orderBy: { createdAt: 'asc' },
    });
    const rowsByProduct = new Map<string, typeof supplierRows>();
    for (const row of supplierRows) {
      const list = rowsByProduct.get(row.productId) ?? [];
      list.push(row);
      rowsByProduct.set(row.productId, list);
    }
    // "зроби так що в кталозі товарів показувато до яких специфікацій
    // підвязаний товар" (2026-11-05) — distinct assembly count per product,
    // same batch-fetch-then-group shape as supplierRows just above (one
    // query for the whole page, never N+1). Distinct by assemblyId (not a
    // raw row count) — a product can have more than one BOM line within
    // the SAME assembly (different cut dimensions), which should still
    // read as "used in 1 specification", not 2.
    const usageRows = await this.prisma.tenant.assemblyComponent.findMany({
      where: { productId: { in: items.map((p) => p.id) } },
      select: { productId: true, assemblyId: true },
    });
    const assemblyIdsByProduct = new Map<string, Set<string>>();
    for (const row of usageRows) {
      if (!row.productId) continue;
      const set = assemblyIdsByProduct.get(row.productId) ?? new Set<string>();
      set.add(row.assemblyId);
      assemblyIdsByProduct.set(row.productId, set);
    }

    const itemsWithSuppliers = items.map((p) => {
      const rows = rowsByProduct.get(p.id) ?? [];
      const resolvedSuppliers =
        rows.length > 0
          ? rows.map((r) => ({ supplierId: r.supplierId, price: r.price, isDefault: r.isDefault }))
          : p.defaultSupplierId
            ? [{ supplierId: p.defaultSupplierId, price: null, isDefault: true }]
            : [];
      return { ...p, resolvedSuppliers, usedInAssembliesCount: assemblyIdsByProduct.get(p.id)?.size ?? 0 };
    });

    return { items: itemsWithSuppliers, total, limit: take, offset: skip };
  }

  async update(user: RequestUser, id: string, dto: UpdateProductDto) {
    const before = await this.findOne(user, id);
    try {
      const product = await this.prisma.tenant.product.update({ where: { id }, data: dto as any });
      // Трейл німецьких цін (2026-12-13) — one row per field that really
      // moved; an untouched save writes nothing. See
      // ProductPriceHistoryService.
      await this.priceHistory.record(user, id, before, product);
      await this.auditService.record({
        companyId: user.companyId,
        actorUserId: user.userId,
        action: 'product.updated',
        entityType: 'Product',
        entityId: id,
        before,
        after: product,
      });
      return product;
    } catch (err) {
      throw this.translatePrismaError(err, dto.article);
    }
  }

  /** Soft delete only — matches the schema-wide convention (Phase 3 §1); a product with order/stock history is never hard-removed. */
  async remove(user: RequestUser, id: string) {
    const before = await this.findOne(user, id);
    const product = await this.prisma.tenant.product.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    await this.auditService.record({
      companyId: user.companyId,
      actorUserId: user.userId,
      action: 'product.deleted',
      entityType: 'Product',
      entityId: id,
      before,
    });
    return product;
  }

  /**
   * One request soft-deletes every id, instead of the frontend firing N
   * parallel `DELETE /products/:id` calls — real incident: a "select all"
   * bulk delete of ~140 products blew straight through the global
   * per-client rate limit (`app.module.ts`'s `ThrottlerModule`, 100
   * req/60s), so only however many requests fit under whatever budget was
   * left actually succeeded and the rest silently 429'd. A single request
   * doesn't touch that limit at all, however many rows it covers.
   */
  async bulkRemove(user: RequestUser, ids: string[]) {
    const products = await this.prisma.tenant.product.findMany({
      where: { id: { in: ids }, deletedAt: null },
    });
    if (products.length === 0) return { deletedCount: 0 };

    await this.prisma.tenant.product.updateMany({
      where: { id: { in: products.map((p) => p.id) } },
      data: { deletedAt: new Date() },
    });

    await Promise.all(
      products.map((before) =>
        this.auditService.record({
          companyId: user.companyId,
          actorUserId: user.userId,
          action: 'product.deleted',
          entityType: 'Product',
          entityId: before.id,
          before,
        }),
      ),
    );

    return { deletedCount: products.length };
  }

  /** Linked suppliers, each with its own optional price — joined with the supplier's name so the frontend never needs a second round-trip. */
  async getSuppliers(user: RequestUser, productId: string) {
    await this.findOne(user, productId);
    const rows = await this.prisma.tenant.productSupplier.findMany({
      where: { productId },
      include: { supplier: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      supplierId: r.supplierId,
      supplierName: r.supplier.name,
      price: r.price,
      isDefault: r.isDefault,
    }));
  }

  /**
   * Replace-set, same convention as AssembliesService#setComponents: delete
   * every existing row and re-create the provided list in one go — no
   * partial-update endpoint, so every save is a clean, fully-specified set.
   *
   * The default supplier's price (when present) also overwrites
   * `sellPriceEur` — the one cost basis every BOM/valuation calculation in
   * this app is pinned to (assemblies.service.ts's own header comment).
   * `sellPriceEur` stays a plain editable field on the product form too
   * (manual override), so this is "last write wins", same as the other
   * sync point in PurchaseOrdersService#receive.
   */
  async setSuppliers(user: RequestUser, productId: string, dto: SetProductSuppliersDto) {
    await this.findOne(user, productId);
    await this.prisma.tenant.productSupplier.deleteMany({ where: { productId } });
    if (dto.suppliers.length > 0) {
      await this.prisma.tenant.productSupplier.createMany({
        data: dto.suppliers.map((line) => ({
          productId,
          supplierId: line.supplierId,
          price: line.price,
          isDefault: line.isDefault ?? false,
        })) as any,
      });
    }
    const defaultLine = dto.suppliers.find((line) => line.isDefault && line.price !== undefined);
    if (defaultLine) {
      await this.prisma.tenant.product.update({ where: { id: productId }, data: { sellPriceEur: defaultLine.price } });
    }
    return this.getSuppliers(user, productId);
  }

  private translatePrismaError(err: unknown, article?: string): Error {
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2002') {
        return new CodedConflictException('PRODUCT_ARTICLE_ALREADY_EXISTS', `A product with article "${article}" already exists.`);
      }
      if (err.code === 'P2003' || err.code === 'P2025') {
        return new CodedNotFoundException(
          'PRODUCT_REFERENCED_ENTITY_NOT_FOUND',
          'Referenced unit or supplier does not exist for this company (composite FK, decision 4).',
        );
      }
    }
    return err as Error;
  }
}
