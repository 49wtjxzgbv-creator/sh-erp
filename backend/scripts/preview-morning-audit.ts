/**
 * Prints the morning audit exactly as the bot would send it, WITHOUT
 * sending it (2026-12-28 — "аудит який приходить в боті якийсь
 * безтолковий").
 *
 * Read-only: `analyse()` is queries and arithmetic, `render()` is string
 * building, and the Telegram client is never constructed. Exists because
 * the only way to judge whether this report reads clearly is to read the
 * real one, against the real database, rather than a fixture.
 *
 * Run through ops/preview-morning-audit.sh, which loads the bot's own env.
 */
import { PrismaService } from '../src/prisma/prisma.service';
import { MorningAuditService } from '../src/modules/sourcing-bot/morning-audit.service';

async function main(): Promise<void> {
  const companyId = process.env.SOURCING_BOT_COMPANY_ID;
  if (!companyId) throw new Error('SOURCING_BOT_COMPANY_ID is not set.');

  const prisma = new PrismaService();
  await prisma.onModuleInit();
  // No Telegram client: `analyse` and `render` never touch it, and
  // constructing one here would need the bot token for nothing.
  const service = new MorningAuditService(prisma, null as never);

  const result = await service.analyse(companyId);
  // The HTML the bot posts, unwrapped so it can be read in a terminal.
  const message = service
    .render(result)
    .replace(/<\/?(b|i)>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

  console.log('='.repeat(64));
  console.log(message);
  console.log('='.repeat(64));
  console.log(`\n[${message.length} символів, ${message.split('\n').length} рядків]`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
