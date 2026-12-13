import { Injectable, Logger } from '@nestjs/common';
import { Prisma, ProductPriceChangeSource, ProductPriceField } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RequestUser } from '../../common/decorators/current-user.decorator';

/**
 * Історія німецьких цін (2026-12-13 — "вносимо нову ціну німецьку з пдв
 * і без пдв вона застосовується але також бачимо і стару ціну яка була
 * до цього").
 *
 * Only the two German benchmarks are tracked, and that is a decision
 * rather than a start: they are the prices that come from outside and
 * move on somebody else's schedule, so "what was it before, and when did
 * it change" is a real question about them. Our own cost follows the
 * supplier price and already has its own trail in the audit log.
 *
 * Both write paths go through here — the product card and «Імпорт цін
 * (Німеччина)» — because a history that only knows about hand edits
 * would quietly lose exactly the bulk changes worth seeing.
 */
const TRACKED_FIELDS: Array<{ column: 'germanPriceExclVat' | 'germanPriceInclVat'; field: ProductPriceField }> = [
  { column: 'germanPriceExclVat', field: 'GERMAN_EXCL_VAT' },
  { column: 'germanPriceInclVat', field: 'GERMAN_INCL_VAT' },
];

type PriceSnapshot = Partial<Record<'germanPriceExclVat' | 'germanPriceInclVat', Prisma.Decimal | number | string | null>>;

function toNumber(value: Prisma.Decimal | number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface ProductPriceChangeRow {
  id: string;
  field: ProductPriceField;
  oldValue: number | null;
  newValue: number | null;
  source: ProductPriceChangeSource;
  changedAt: Date;
  changedBy: { id: string; fullName: string } | null;
}

@Injectable()
export class ProductPriceHistoryService {
  private readonly logger = new Logger(ProductPriceHistoryService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes one row per field that actually moved. Saving a form without
   * touching the prices writes nothing — the list has to be a list of
   * real movements, not of times somebody pressed Save.
   *
   * Rounded to the stored scale (2 decimals) before comparing, so a
   * Decimal that round-trips as `9.650` never reads as a change from
   * `9.65`.
   */
  async record(
    user: RequestUser,
    productId: string,
    before: PriceSnapshot,
    after: PriceSnapshot,
    source: ProductPriceChangeSource = 'MANUAL',
  ): Promise<void> {
    const rows: Prisma.ProductPriceChangeCreateManyInput[] = [];

    for (const { column, field } of TRACKED_FIELDS) {
      const oldValue = toNumber(before[column]);
      const newValue = toNumber(after[column]);
      const same = oldValue === null && newValue === null ? true : oldValue !== null && newValue !== null && Math.abs(oldValue - newValue) < 0.005;
      if (same) continue;

      rows.push({
        productId,
        field,
        oldValue,
        newValue,
        source,
        changedById: user.userId,
      } as Prisma.ProductPriceChangeCreateManyInput);
    }

    if (rows.length === 0) return;

    // companyId is stamped by the tenant extension on the top-level
    // payload — see the заявка incident in material-issue-requests.
    await this.prisma.tenant.productPriceChange.createMany({ data: rows as never });
    this.logger.log(`Product ${productId}: ${rows.length} German price change(s) recorded (${source}).`);
  }

  /** Newest first — the question is always "what was it before this". */
  async list(user: RequestUser, productId: string): Promise<ProductPriceChangeRow[]> {
    const rows = await this.prisma.tenant.productPriceChange.findMany({
      where: { productId },
      orderBy: { changedAt: 'desc' },
      include: { changedBy: { select: { id: true, fullName: true } } },
    });

    return rows.map((row) => ({
      id: row.id,
      field: row.field,
      oldValue: toNumber(row.oldValue),
      newValue: toNumber(row.newValue),
      source: row.source,
      changedAt: row.changedAt,
      changedBy: row.changedBy ?? null,
    }));
  }
}
