import { Injectable } from '@nestjs/common';
import { CodedNotFoundException } from '../../common/api-exceptions';
import { RequestUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { renderHtmlToPdf } from '../../common/pdf/html-to-pdf';
import { renderStockCostHtml } from './stock-cost-renderer';

/**
 * What the warehouse is worth at cost, and what makes it up (2026-12-19
 * — "бачити оцінку складу по собівартості, детально бачити що скільки
 * коштує ... і коли цікаво натискати наприклад на короба бачити які є
 * яка кількість по кожному коробу і яка їх собівартість").
 *
 * COST BASIS: `sellPriceEur`. Not a shortcut — it is this app's one
 * explicit rule, the same basis BOM cost, production materials cost and
 * the existing valuation report are all pinned to (see
 * assemblies.service.ts, which spells it out). The other four price
 * columns are reference figures and are never multiplied into a total
 * anywhere. Measured before choosing: of the 251 products in stock,
 * `localPriceExclVat` is filled on 5 — a report built on it would have
 * valued the whole warehouse at 1 975 € and printed a zero next to every
 * короб.
 */
@Injectable()
export class StockCostService {
  constructor(private readonly prisma: PrismaService) {}

  async getStockCost(_user: RequestUser, groupBy: 'group' | 'supplier') {
    const products = await this.prisma.tenant.product.findMany({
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
        suppliers: {
          select: { price: true, isDefault: true, supplier: { select: { id: true, name: true } } },
        },
      },
    });

    const buckets = new Map<string, { key: string; name: string; position: number; items: StockCostItem[] }>();

    for (const p of products) {
      const unitCost = Number(p.sellPriceEur ?? 0);
      const qty = Number(p.qty);
      const bucket = groupBy === 'supplier' ? supplierOf(p) : groupOf(p);

      const entry = buckets.get(bucket.key) ?? { ...bucket, items: [] as StockCostItem[] };
      entry.items.push({
        productId: p.id,
        article: p.article,
        name: p.nameUk ?? p.name,
        unit: p.unit?.name ?? null,
        qty,
        unitCost,
        cost: qty * unitCost,
        /** Nothing to multiply by — the line would otherwise read as a free part. */
        missingPrice: unitCost === 0,
      });
      buckets.set(bucket.key, entry);
    }

    const groups = [...buckets.values()]
      .map((b) => ({
        key: b.key,
        name: b.name,
        itemCount: b.items.length,
        /** Items with no price at all, so the group's total can be read with the right amount of trust. */
        missingPriceCount: b.items.filter((i) => i.missingPrice).length,
        totalCost: round2(b.items.reduce((s, i) => s + i.cost, 0)),
        items: b.items.sort((a, z) => z.cost - a.cost),
      }))
      .sort((a, z) => z.totalCost - a.totalCost);

    return {
      groupBy,
      groups,
      totalCost: round2(groups.reduce((s, g) => s + g.totalCost, 0)),
      finishedGoods: await this.finishedGoodsInStock(),
    };
  }

  /**
   * The same report as a printable sheet, narrowed to a chosen subset
   * (2026-12-19 — "з можливістю обирати категорії і товари які
   * потраплять у цей звіт").
   *
   * Filtering happens AFTER the valuation is built, not inside the
   * query: the totals a reader checks against the screen have to be the
   * same arithmetic, and a second code path computing them would be a
   * second chance to disagree.
   */
  async renderPdf(
    user: RequestUser,
    input: { groupBy: 'group' | 'supplier'; groupKeys?: string[]; productIds?: string[] },
  ): Promise<{ pdf: Buffer; filename: string }> {
    const full = await this.getStockCost(user, input.groupBy);

    const wantedGroups = input.groupKeys?.length ? new Set(input.groupKeys) : null;
    const wantedProducts = input.productIds?.length ? new Set(input.productIds) : null;

    const groups = full.groups
      .filter((g) => !wantedGroups || wantedGroups.has(g.key))
      .map((g) => {
        const items = g.items.filter((i) => !wantedProducts || wantedProducts.has(i.productId));
        return { name: g.name, items, totalCost: round2(items.reduce((s, i) => s + i.cost, 0)) };
      })
      // A group left with nothing after the item filter is not printed —
      // an empty heading reads as "this group is worth zero".
      .filter((g) => g.items.length > 0);

    const totalCost = round2(groups.reduce((s, g) => s + g.totalCost, 0));
    const pdf = await renderHtmlToPdf(
      renderStockCostHtml({
        lens: input.groupBy === 'supplier' ? 'За постачальниками' : 'За групами',
        groups,
        totalCost,
        // Says so on the sheet, so a smaller figure is never mistaken
        // for the whole warehouse.
        partial: Boolean(wantedGroups || wantedProducts),
      }),
    );
    return { pdf, filename: `Собівартість-складу-${new Date().toISOString().slice(0, 10)}.pdf` };
  }

  // -------------------------------------------------------------------
  // Managing the groups themselves (2026-12-19 — "додай можливість
  // редагувати і переміщати по групах").
  //
  // The script that first sorted the warehouse used a regex over German
  // part names. It got most of it right and it will never get all of it
  // right — «Інше» exists precisely because some parts do not announce
  // what they are — so the classification has to be correctable from the
  // screen that reveals the mistake.
  // -------------------------------------------------------------------

  async listGroups(_user: RequestUser) {
    return this.prisma.tenant.stockGroup.findMany({
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, position: true, _count: { select: { products: true } } },
    });
  }

  async createGroup(user: RequestUser, name: string) {
    const position = await this.prisma.tenant.stockGroup.count();
    return this.prisma.tenant.stockGroup.create({
      data: { companyId: user.companyId, name: name.trim(), position },
    });
  }

  async renameGroup(_user: RequestUser, id: string, name: string) {
    return this.prisma.tenant.stockGroup.update({ where: { id }, data: { name: name.trim() } });
  }

  /**
   * Deleting a group does NOT touch its products — the FK is ON DELETE
   * SET NULL, so they fall back into «Без групи» and stay visible.
   * Losing sight of stock because a label was removed would be the
   * worst possible reading of "delete a group".
   */
  async deleteGroup(_user: RequestUser, id: string) {
    await this.prisma.tenant.stockGroup.delete({ where: { id } });
    return { deleted: true };
  }

  /** Moves products between groups; `stockGroupId: null` drops them into «Без групи». */
  async assignProducts(_user: RequestUser, productIds: string[], stockGroupId: string | null) {
    if (stockGroupId) {
      // Scoped by the tenant client, so this also proves the group is ours.
      const group = await this.prisma.tenant.stockGroup.findUnique({ where: { id: stockGroupId } });
      if (!group) throw new CodedNotFoundException('STOCK_GROUP_NOT_FOUND', 'Групу не знайдено.');
    }
    const { count } = await this.prisma.tenant.product.updateMany({
      where: { id: { in: productIds } },
      data: { stockGroupId },
    });
    return { moved: count };
  }

  /**
   * Finished units sitting in the warehouse, at the cost actually
   * recorded when they were produced — a real figure, unlike the
   * products above whose cost is a current price times a quantity.
   * Kept as its own block for exactly that reason.
   */
  private async finishedGoodsInStock() {
    const rows = await this.prisma.tenant.finishedGood.findMany({
      where: { status: 'IN_STOCK' },
      select: { unitCostLocalEur: true, assembly: { select: { id: true, name: true, article: true } } },
    });

    const byAssembly = new Map<string, { assemblyId: string; article: string | null; name: string; units: number; cost: number }>();
    for (const r of rows) {
      const entry = byAssembly.get(r.assembly.id) ?? {
        assemblyId: r.assembly.id,
        article: r.assembly.article,
        name: r.assembly.name,
        units: 0,
        cost: 0,
      };
      entry.units += 1;
      entry.cost += Number(r.unitCostLocalEur);
      byAssembly.set(r.assembly.id, entry);
    }

    const items = [...byAssembly.values()].map((i) => ({ ...i, cost: round2(i.cost) })).sort((a, z) => z.cost - a.cost);
    return { units: rows.length, totalCost: round2(items.reduce((s, i) => s + i.cost, 0)), items };
  }
}

/**
 * Exported, and it has to be: the controller's return type is inferred
 * from this service, and `nest build` emits declarations — an unexported
 * interface in that position fails with TS4053 ("cannot be named"). It
 * compiled locally because `tsc --noEmit` never generates them.
 */
export interface StockCostItem {
  productId: string;
  article: string;
  name: string;
  unit: string | null;
  qty: number;
  unitCost: number;
  cost: number;
  missingPrice: boolean;
}

type ProductForCost = {
  stockGroup: { id: string; name: string; position: number } | null;
  suppliers: Array<{ price: unknown; isDefault: boolean; supplier: { id: string; name: string } }>;
};

function groupOf(p: ProductForCost) {
  return p.stockGroup
    ? { key: p.stockGroup.id, name: p.stockGroup.name, position: p.stockGroup.position }
    : { key: 'none', name: 'Без групи', position: 9999 };
}

/**
 * One supplier per product, because a valuation that listed a part under
 * two of them would count its money twice.
 *
 * 240 of the 251 products in stock have exactly one supplier anyway; for
 * the ten that have two, `isDefault` decides, then the cheaper offer —
 * the one we would actually buy at.
 */
function supplierOf(p: ProductForCost) {
  if (p.suppliers.length === 0) return { key: 'none', name: 'Без постачальника', position: 9999 };
  const chosen =
    p.suppliers.find((s) => s.isDefault) ??
    [...p.suppliers].sort((a, z) => Number(a.price ?? Infinity) - Number(z.price ?? Infinity))[0];
  return { key: chosen.supplier.id, name: chosen.supplier.name, position: 0 };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
