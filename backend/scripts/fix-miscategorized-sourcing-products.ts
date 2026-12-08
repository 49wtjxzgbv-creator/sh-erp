/**
 * One-time fix (2026-11-11) — "переглянь всі наші товари і передивись на
 * відповідність товара до якого постачальника". A full review of all 302
 * sourcing-tracked products against their 10 categories found one real
 * mismatch: category G_V ("Привідна механіка — ролики та шестерні")
 * contained 8 conveyor-belt/brush-strip products that thematically belong
 * in category J ("Конвеєрні стрічки, щітки та ущільнювачі" — J's own name
 * literally says "конвеєрні стрічки"/"щітки", and J already has the exact
 * same product types), plus 1 plain fastener that belongs in A ("Метизи").
 * Every other category was checked and found internally consistent — no
 * other reassignments needed.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register scripts/fix-miscategorized-sourcing-products.ts            # dry run
 *   npx ts-node -r tsconfig-paths/register scripts/fix-miscategorized-sourcing-products.ts --apply     # actually writes
 *
 * Run with DATABASE_URL pointed at MIGRATION_DATABASE_URL (RLS-bypassing
 * superuser connection), same convention as every other one-off backfill
 * this session.
 */
import { PrismaClient } from '@prisma/client';

const TO_J = ['271576', '297874', '436379', '279789', '288467', '288482', '409239', '418250']; // Bürstenleiste/Brush strip x3, Transportband x5
const TO_A = ['249915']; // "Flat head screw with slot and shoulder M 6 x 25"

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();

  const companySlugArg = process.argv.find((a) => a.startsWith('--company-slug='));
  const companySlug = companySlugArg ? companySlugArg.split('=')[1] : '131313';
  const company = await prisma.company.findUnique({ where: { slug: companySlug } });
  if (!company) {
    console.error(`No company with slug "${companySlug}" found. Aborting.`);
    await prisma.$disconnect();
    process.exit(1);
  }
  console.log(`Target company: ${company.name} (slug "${companySlug}")`);

  const categories = await prisma.sourcingCategory.findMany({
    where: { companyId: company.id, code: { in: ['A', 'J', 'G_V'] } },
    select: { id: true, code: true, name: true },
  });
  const categoryIdByCode = new Map(categories.map((c) => [c.code, c.id]));
  for (const code of ['A', 'J', 'G_V']) {
    if (!categoryIdByCode.has(code)) {
      console.error(`Category code "${code}" not found for this company. Aborting.`);
      await prisma.$disconnect();
      process.exit(1);
    }
  }

  const toJProducts = await prisma.product.findMany({
    where: { companyId: company.id, article: { in: TO_J } },
    select: { id: true, article: true, name: true, sourcingCategoryId: true },
  });
  const toAProducts = await prisma.product.findMany({
    where: { companyId: company.id, article: { in: TO_A } },
    select: { id: true, article: true, name: true, sourcingCategoryId: true },
  });

  console.log(`\n-> J (${categoryIdByCode.get('J')}):`);
  for (const p of toJProducts) console.log(`   ${p.article} — ${p.name} (currently: ${p.sourcingCategoryId})`);
  console.log(`\n-> A (${categoryIdByCode.get('A')}):`);
  for (const p of toAProducts) console.log(`   ${p.article} — ${p.name} (currently: ${p.sourcingCategoryId})`);

  const missingJ = TO_J.filter((a) => !toJProducts.some((p) => p.article === a));
  const missingA = TO_A.filter((a) => !toAProducts.some((p) => p.article === a));
  if (missingJ.length || missingA.length) {
    console.warn(`\nWARNING: articles not found for this company: ${[...missingJ, ...missingA].join(', ')}`);
  }

  if (!apply) {
    console.log('\nDry run only — rerun with --apply to write.');
    await prisma.$disconnect();
    return;
  }

  const jResult = await prisma.product.updateMany({
    where: { id: { in: toJProducts.map((p) => p.id) } },
    data: { sourcingCategoryId: categoryIdByCode.get('J') },
  });
  const aResult = await prisma.product.updateMany({
    where: { id: { in: toAProducts.map((p) => p.id) } },
    data: { sourcingCategoryId: categoryIdByCode.get('A') },
  });
  console.log(`\nMoved ${jResult.count} products to J, ${aResult.count} products to A.`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('FIX FAILED:', err);
  process.exit(1);
});
