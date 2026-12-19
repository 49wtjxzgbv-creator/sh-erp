/**
 * Sorts the warehouse into stock groups (2026-12-19 — "короба метизи
 * ... і коли цікаво натискати наприклад на короба").
 *
 * DRY RUN BY DEFAULT. Classifying somebody's warehouse with a regex over
 * German part names is a decision that should be read before it is made,
 * so nothing is written until `--apply` — and even then only the
 * `stockGroupId` column is touched.
 *
 * The rules were built from the live catalogue and reviewed by the user
 * before this script existed; «Інше» deliberately stays a group rather
 * than being forced somewhere, because a wrong group is worse than an
 * honest one.
 *
 *   ops/backfill-stock-groups.sh            # show what would change
 *   ops/backfill-stock-groups.sh --apply    # write it
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');

/** First match wins, so the order of this list IS the classification. */
const RULES: Array<{ group: string; test: (name: string, sourcingCode: string | null) => boolean }> = [
  { group: 'Короба', test: (n) => /u-blech/i.test(n) },
  {
    group: 'Метизи',
    test: (n, code) => code === 'A' || /(Schraube|Mutter|Scheibe|Stift|Gewinde|DIN |ISO |screw|washer|nut)/i.test(n),
  },
  { group: 'Стрічки, щітки, ущільнювачі', test: (n) => /(Transportband|Förderband|Bürste|Dichtung|Riemen)/i.test(n) },
  { group: 'Ролики та шестерні', test: (n) => /(Impeller|Umlenkrad|Antriebsrad|Rolle|Zahnrad|Kettenrad|Ritzel|ролик)/i.test(n) },
  { group: 'Підшипники', test: (n) => /(Lager|bearing)/i.test(n) },
  { group: 'Мотор-редуктори', test: (n) => /(Motor|Getriebe)/i.test(n) },
  { group: 'Пневматика', test: (n) => /(Zylinder|Pneumat|Ventil)/i.test(n) },
  { group: 'Електрика', test: (n) => /(Kabel|Schalter|Sensor|Klemme)/i.test(n) },
  { group: 'Кріплення та планки', test: (n) => /(Befestigung|Halter|Winkel|планка|Platte)/i.test(n) },
  { group: 'Листові деталі', test: (n) => /(Blechbiegeteil|Laserteil|Blech)/i.test(n) },
  { group: 'Профіль, труба, вали', test: (n) => /(Profil|Rohr|Vierkant|Welle|Achse)/i.test(n) },
  { group: 'Інше', test: () => true },
];

async function main() {
  const companyId = process.env.SOURCING_BOT_COMPANY_ID;
  if (!companyId) throw new Error('SOURCING_BOT_COMPANY_ID is not set — cannot choose a company.');
  // Session-wide for the READ pass below. The writes set it again inside
  // their own transaction — see the comment there for why that is not
  // redundant.
  await prisma.$executeRaw`SELECT set_config('app.current_company_id', ${companyId}, false)`;

  const products = await prisma.product.findMany({
    where: { companyId, deletedAt: null },
    select: {
      id: true,
      article: true,
      name: true,
      qty: true,
      sellPriceEur: true,
      stockGroupId: true,
      sourcingCategory: { select: { code: true } },
    },
  });

  const planned = new Map<string, Array<(typeof products)[number]>>();
  for (const p of products) {
    const group = RULES.find((r) => r.test(p.name, p.sourcingCategory?.code ?? null))!.group;
    planned.set(group, [...(planned.get(group) ?? []), p]);
  }

  console.log(`${products.length} products, ${planned.size} groups\n`);
  for (const [group, items] of [...planned.entries()].sort()) {
    const inStock = items.filter((i) => Number(i.qty) > 0);
    const value = inStock.reduce((s, i) => s + Number(i.qty) * Number(i.sellPriceEur ?? 0), 0);
    console.log(`${group.padEnd(30)} ${String(items.length).padStart(4)} поз. ` + `${String(inStock.length).padStart(4)} на складі  ${value.toFixed(2).padStart(12)} €`);
  }

  if (!APPLY) {
    console.log('\nDRY RUN — nothing written. Re-run with --apply.');
    await prisma.$disconnect();
    return;
  }

  /*
   * ONE transaction, and that is not a nicety — it is the only way the
   * writes see the tenant setting at all.
   *
   * `set_config` is per-CONNECTION, and Prisma hands each statement
   * whichever pooled connection is free. The first version set it once
   * and then wrote: the reads happened to land on the same connection
   * and worked, the first INSERT landed on another and Postgres
   * rejected it with "new row violates row-level security policy".
   * Inside an interactive transaction every statement runs on one
   * connection, so `true` (transaction-local) is both correct and
   * self-cleaning.
   */
  const moved = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_company_id', ${companyId}, true)`;

      let count = 0;
      for (const [position, [group, items]] of [...planned.entries()].entries()) {
        const row = await tx.stockGroup.upsert({
          where: { companyId_name: { companyId, name: group } },
          create: { companyId, name: group, position },
          update: { position },
        });
        const ids = items.filter((i) => i.stockGroupId !== row.id).map((i) => i.id);
        if (ids.length === 0) continue;
        await tx.product.updateMany({ where: { id: { in: ids } }, data: { stockGroupId: row.id } });
        count += ids.length;
      }
      return count;
    },
    { timeout: 120_000 },
  );
  console.log(`\nApplied: ${moved} products assigned.`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
