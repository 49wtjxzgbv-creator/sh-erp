/**
 * Fills `Product.nameUk` for a company's catalogue (2026-12-08).
 *
 * WHY THIS EXISTS, measured rather than assumed: of this company's 398
 * product names, 339 are Latin-only German — "Sechskantschraube_M12 x
 * 120", "Rillenkugellager-6205-2RS", "Distanzhülse". The Mini App searches
 * `article` + `name`, so a Ukrainian speaker typing "болт", "підшипник" or
 * "втулка" matched NOTHING for 85% of the catalogue. The app could already
 * translate a name on demand, but that result lived in a client-side query
 * cache: no query could see it, and every session paid to translate the
 * same names again.
 *
 * This writes the translation down once, so search can use it.
 *
 * `name` is NOT touched. It stays the single source of truth — it is the
 * string suppliers quote against and the one printed on RFQ documents.
 * `nameUk` is a search/display aid beside it.
 *
 * Read-only by default: prints every translation it WOULD write and
 * changes nothing. Pass APPLY=1 to write.
 *
 *   npx ts-node scripts/backfill-product-name-uk.ts <companyId>
 *   APPLY=1 npx ts-node scripts/backfill-product-name-uk.ts <companyId>
 *   APPLY=1 LIMIT=20 npx ts-node scripts/backfill-product-name-uk.ts <companyId>
 *
 * Re-runnable: only rows whose `nameUk` is still NULL are considered, so a
 * run that dies halfway can simply be run again, and new products added
 * later get picked up by running it once more. Nothing is ever
 * re-translated, which is what keeps the cost of a second run at zero.
 *
 * Translation goes through the company's OWN configured AI provider, via
 * exactly the same `AiSettingsService` + adapter path the Mini App's
 * on-demand translate already uses — so there is no second place where a
 * provider/key decision is made, and no new key to configure.
 */
import { NestFactory } from '@nestjs/core';
import { SourcingAppModule } from '../src/modules/sourcing-bot/sourcing-app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AiSettingsService } from '../src/modules/ai/ai-settings.service';
import { GeminiAdapter } from '../src/modules/ai/providers/gemini.adapter';
import { DeepSeekAdapter } from '../src/modules/ai/providers/deepseek.adapter';
import { ClaudeAdapter } from '../src/modules/ai/providers/claude.adapter';
import type { AiProviderPort } from '../src/modules/ai/providers/ai-provider.port';

/*
 * This script boots SourcingAppModule, which imports SourcingBotModule —
 * whose service starts a Telegram `getUpdates` loop on init. Telegram
 * permits exactly one consumer per token, so without this the script
 * becomes a second poller and the LIVE bot starts losing updates with a
 * 409 for as long as the backfill runs. Set before Nest builds anything.
 */
process.env.SOURCING_BOT_POLLING = 'off';

const COMPANY_ID = process.argv[2];
const APPLY = process.env.APPLY === '1';
const LIMIT = process.env.LIMIT ? Number(process.env.LIMIT) : undefined;

/** One name per call. Batching them into a single prompt was tried and rejected: the model silently drops or reorders lines, and a mismatch there writes the WRONG Ukrainian name onto a product — a failure nobody would notice by reading the list. */
function prompt(name: string): string {
  return [
    'Переклади назву технічної деталі з німецької/англійської на українську.',
    'Це каталог комплектуючих для конвеєрного обладнання.',
    '',
    'Правила:',
    '- Поверни ЛИШЕ переклад, без пояснень, без лапок.',
    '- Розміри, стандарти (DIN, ISO), позначення сталі та артикули залиши як є: "M12 x 120", "DIN 933", "8.8", "6205-2RS".',
    '- Якщо назва вже українська — поверни її без змін.',
    '- Не вигадуй характеристик, яких немає у вхідній назві.',
    '',
    `Назва: ${name}`,
  ].join('\n');
}

async function main() {
  if (!COMPANY_ID) {
    console.error('Usage: npx ts-node scripts/backfill-product-name-uk.ts <companyId>');
    process.exit(1);
  }

  const app = await NestFactory.createApplicationContext(SourcingAppModule, { logger: ['error', 'warn'] });
  const settings = app.get(AiSettingsService);
  const adapters: Record<string, AiProviderPort> = {
    gemini: app.get(GeminiAdapter),
    deepseek: app.get(DeepSeekAdapter),
    claude: app.get(ClaudeAdapter),
  };

  /*
   * Tenant scope comes from the app's OWN PrismaService, not a fresh
   * PrismaClient (corrected 2026-12-08 after the first run died with "No
   * tenant context available"). `AiSettingsService` reads through
   * `prisma.tenant`, which resolves an AsyncLocalStorage context — a
   * `SET LOCAL` issued on some other client's connection does nothing for
   * it. `runInTenantTransaction` is the one call that populates BOTH
   * layers, which is exactly why it exists.
   *
   * `userId` is required by TenantContext. Nothing this script writes is
   * attributed to a person, so it carries the company's own id there: a
   * made-up uuid would be worse, and a real employee's id would put their
   * name on 398 rows they never touched.
   */
  const prisma = app.get(PrismaService);
  const ctx = { companyId: COMPANY_ID, userId: COMPANY_ID };
  try {
    const { provider, apiKey, pending } = await prisma.runInTenantTransaction(ctx, async (tx) => ({
      provider: await settings.getProvider(COMPANY_ID),
      apiKey: await settings.getEffectiveApiKey(COMPANY_ID),
      pending: await tx.product.findMany({
        where: { deletedAt: null, nameUk: null },
        select: { id: true, article: true, name: true },
        orderBy: { article: 'asc' },
        ...(LIMIT ? { take: LIMIT } : {}),
      }),
    }));

    const adapter = adapters[provider] ?? adapters.gemini;
    console.log(`Provider: ${provider}. Products without nameUk: ${pending.length}.`);
    console.log(APPLY ? 'APPLY=1 — writing.\n' : 'DRY RUN — nothing will be written. Re-run with APPLY=1.\n');

    let written = 0;
    let failed = 0;
    for (const product of pending) {
      let translated: string;
      try {
        const result = await adapter.generateContent([{ role: 'user', parts: [{ text: prompt(product.name) }] }], apiKey);
        translated = (result.message.parts ?? [])
          .map((p) => p.text ?? '')
          .join('')
          .trim()
          .replace(/^["«»']|["«»']$/g, '');
      } catch (err) {
        // One bad name must not abandon the other 397. Null stays null, so
        // the next run retries exactly these.
        failed++;
        console.warn(`  ✗ ${product.article}: ${err instanceof Error ? err.message : err}`);
        continue;
      }

      if (!translated || translated === product.name) {
        // Identical output means the name was already Ukrainian (or the
        // model declined). Writing it anyway is right: it stops the next
        // run from paying to ask again, and search over a duplicate value
        // costs nothing.
        if (!translated) {
          failed++;
          console.warn(`  ✗ ${product.article}: empty translation`);
          continue;
        }
      }

      console.log(`  ${product.article}  ${product.name}\n      → ${translated}`);
      if (APPLY) {
        // One transaction per product on purpose: a 398-name run takes
        // minutes of provider latency, and holding a single transaction
        // open across all of it would pin a connection and lose everything
        // on any one failure.
        await prisma.runInTenantTransaction(ctx, (tx) => tx.product.update({ where: { id: product.id }, data: { nameUk: translated } }));
        written++;
      }
    }

    console.log(`\nDone. ${APPLY ? `${written} written` : `${pending.length - failed} would be written`}, ${failed} failed.`);
  } finally {
    // PrismaService is the Nest container's own singleton — closing the
    // app disconnects it; calling $disconnect here as well would race it.
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
