/**
 * One-time seed (2026-11-09) for the procurement sourcing bot's data —
 * "потрібен якийсь зручний бот телеграм щоб це всек було зручно
 * опрацьовувати по категоріях з списком можливих постачальників". Reuses
 * everything already researched this session (the published
 * catalog-sourcing-analysis Artifact's categories/RFQ texts/candidate
 * suppliers, plus the article lists extracted into the scratchpad) rather
 * than re-deriving any of it:
 *
 *   1. Creates 7 SourcingCategory rows with their RFQ templates
 *      (seed-data.json, extracted verbatim from the published report).
 *   2. Sets Product.sourcingCategoryId for every article in the four
 *      cat-*.txt lists (also extracted earlier this session) that belong
 *      to each category.
 *   3. Creates 28 SourcingCandidateSupplier rows (seed-data.json) plus a
 *      NOT_CONTACTED SourcingOutreach row for each.
 *
 * Expects `seed-data.json` and the `cat-*.txt` article lists to sit
 * alongside this script (scp'd together, same one-off-script lifecycle as
 * every other backfill this session: dry-run reviewed, then --apply, then
 * deleted from the VPS afterward — kept locally untracked).
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register scripts/seed-sourcing-bot-data.ts            # dry run
 *   npx ts-node -r tsconfig-paths/register scripts/seed-sourcing-bot-data.ts --apply     # actually writes
 *
 * Run with DATABASE_URL pointed at MIGRATION_DATABASE_URL (the RLS-bypassing
 * superuser connection) — same "app_service/app_user would silently see
 * zero rows under RLS" gotcha as every other backfill this session.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { PrismaClient } from '@prisma/client';

interface SeedCategory {
  code: string;
  name: string;
  rfqTemplate: string;
}

interface SeedCandidate {
  categoryCode: string;
  name: string;
  location: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  whatTheyDo: string | null;
}

const CATEGORY_DISPLAY_NAMES: Record<string, string> = {
  A: 'А. Метизи',
  B: 'Б. Різка профільної/квадратної труби в розмір',
  V: 'В. Лазерна різка + гнуття в одному цеху',
  G_A: "Г. Привідна механіка — мотор-редуктори",
  G_B: 'Г. Привідна механіка — підшипники',
  G_V: 'Г. Привідна механіка — ролики та шестерні',
  G_G: 'Г. Привідна механіка — Т-гайки',
};

const ARTICLE_LIST_FILES: Record<string, string> = {
  A: 'cat-A-argip.txt',
  B: 'cat-B-tube.txt',
  V: 'cat-V-laser.txt',
  G_A: 'cat-G-a-motors.txt',
  G_B: 'cat-G-b-bearings.txt',
  G_V: 'cat-G-v-rollers.txt',
  G_G: 'cat-G-g-tnuts.txt',
};

function parseProductIds(fileName: string): string[] {
  const path = join(__dirname, fileName);
  const text = readFileSync(path, 'utf-8');
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => line.split('|')[0]);
}

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();

  const seedData = JSON.parse(readFileSync(join(__dirname, 'seed-data.json'), 'utf-8')) as {
    categories: SeedCategory[];
    candidates: SeedCandidate[];
  };

  // Target company is explicit (2026-11-09 user correction: "ми все це
  // робимо тільки для компанії 131313" — slug "131313" = "Дачник" /
  // Vikno Plus). The article lists extracted earlier this session turned
  // out to span TWO tenants (a second company, "sh", coincidentally shares
  // some of the same ARGIP-style article numbers) — anything not actually
  // owned by the target company is silently skipped below, not an error.
  const companySlugArg = process.argv.find((a) => a.startsWith('--company-slug='));
  const companySlug = companySlugArg ? companySlugArg.split('=')[1] : '131313';
  const company = await prisma.company.findUnique({ where: { slug: companySlug } });
  if (!company) {
    console.error(`No company with slug "${companySlug}" found. Aborting.`);
    await prisma.$disconnect();
    process.exit(1);
  }
  const companyId = company.id;
  console.log(`Target company: ${company.name} (slug "${companySlug}", id ${companyId})`);

  const allProductIds = new Set<string>();
  const idsByCategory: Record<string, string[]> = {};
  for (const [code, file] of Object.entries(ARTICLE_LIST_FILES)) {
    const ids = parseProductIds(file);
    idsByCategory[code] = ids;
    ids.forEach((id) => allProductIds.add(id));
  }

  const products = await prisma.product.findMany({
    where: { id: { in: [...allProductIds] }, companyId },
    select: { id: true, companyId: true, article: true },
  });
  const anyCompanyCount = await prisma.product.count({ where: { id: { in: [...allProductIds] } } });
  const otherCompanyCount = anyCompanyCount - products.length;
  const foundIds = new Set(products.map((p) => p.id));
  const missing = [...allProductIds].filter((id) => !foundIds.has(id));

  console.log(
    `Products matched to ${company.name}: ${products.length} / ${allProductIds.size} ` +
      `(${otherCompanyCount} belong to a different company — skipped; ${missing.length - otherCompanyCount} not found at all)`,
  );
  console.log(`Categories to seed: ${seedData.categories.length}`);
  console.log(`Candidate suppliers to seed: ${seedData.candidates.length}`);
  for (const code of Object.keys(ARTICLE_LIST_FILES)) {
    console.log(`  ${code}: ${idsByCategory[code].length} articles -> sourcingCategoryId`);
  }

  if (!apply) {
    console.log('\nDry run only — rerun with --apply to write.');
    await prisma.$disconnect();
    return;
  }

  // 1. Categories (upsert on companyId+code so a re-run is idempotent).
  const categoryIdByCode = new Map<string, string>();
  for (let i = 0; i < seedData.categories.length; i++) {
    const c = seedData.categories[i];
    const row = await prisma.sourcingCategory.upsert({
      where: { companyId_code: { companyId, code: c.code } },
      create: { companyId, code: c.code, name: CATEGORY_DISPLAY_NAMES[c.code] ?? c.name, rfqTemplate: c.rfqTemplate, sortOrder: i },
      update: { name: CATEGORY_DISPLAY_NAMES[c.code] ?? c.name, rfqTemplate: c.rfqTemplate, sortOrder: i },
    });
    categoryIdByCode.set(c.code, row.id);
  }
  console.log(`Upserted ${categoryIdByCode.size} categories.`);

  // 2. Product.sourcingCategoryId
  let productsUpdated = 0;
  for (const [code, ids] of Object.entries(idsByCategory)) {
    const categoryId = categoryIdByCode.get(code);
    if (!categoryId) continue;
    const realIds = ids.filter((id) => foundIds.has(id));
    const result = await prisma.product.updateMany({
      where: { id: { in: realIds } },
      data: { sourcingCategoryId: categoryId },
    });
    productsUpdated += result.count;
  }
  console.log(`Updated sourcingCategoryId on ${productsUpdated} products.`);

  // 3. Candidate suppliers + NOT_CONTACTED outreach rows.
  let candidatesCreated = 0;
  for (const cand of seedData.candidates) {
    const categoryId = categoryIdByCode.get(cand.categoryCode);
    if (!categoryId) {
      console.warn(`  Skipping candidate "${cand.name}" — unknown category code ${cand.categoryCode}`);
      continue;
    }
    const existing = await prisma.sourcingCandidateSupplier.findFirst({
      where: { companyId, categoryId, name: cand.name },
    });
    if (existing) continue; // idempotent re-run
    const created = await prisma.sourcingCandidateSupplier.create({
      data: {
        companyId,
        categoryId,
        name: cand.name,
        location: cand.location,
        phone: cand.phone,
        email: cand.email,
        website: cand.website,
        whatTheyDo: cand.whatTheyDo,
        source: 'web_search',
      },
    });
    await prisma.sourcingOutreach.create({
      data: { companyId, candidateSupplierId: created.id, status: 'NOT_CONTACTED' },
    });
    candidatesCreated++;
  }
  console.log(`Created ${candidatesCreated} new candidate suppliers (+ outreach rows); ${seedData.candidates.length - candidatesCreated} already existed.`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('SEED FAILED:', err);
  process.exit(1);
});
