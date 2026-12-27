/**
 * Live check of the assistant's business tools (2026-12-15) against the
 * real production database — run once before shipping them.
 *
 * Why this exists rather than trusting the unit specs: the morning audit
 * passed every test it had and still produced a useless first report,
 * because the real order book behaves nothing like a fixture (every open
 * order short of something, five months before its deadline). Numbers
 * that look right in a mock can be meaningless against real rows, and the
 * only way to find that out is to look.
 *
 * READ-ONLY. Every tool here is a query; nothing is written.
 *
 *   npx ts-node -r tsconfig-paths/register scripts/verify-assistant-business-tools.ts
 */
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../src/prisma/prisma.module';
import { AssistantBusinessToolsService } from '../src/modules/sourcing-bot/assistant-business-tools.service';
import { ResolvedSourcingIdentity } from '../src/modules/sourcing-bot/sourcing-identity.service';

/*
 * Provides the tools service DIRECTLY rather than importing
 * `SourcingBotModule`.
 *
 * The first run of this script did import the module, and the log ended
 * with "getUpdates failed: 409" — `SourcingBotService.onModuleInit`
 * starts the Telegram long-polling loop, so this script briefly became a
 * SECOND poller competing with the live bot for the same updates.
 * Telegram allows one, and the loser gets a 409. Nothing broke, but a
 * read-only verification has no business touching the bot at all.
 *
 * `AssistantBusinessToolsService` needs nothing but Prisma, so it can be
 * listed on its own and the rest of the bot stays asleep.
 */
@Module({ imports: [PrismaModule], providers: [AssistantBusinessToolsService] })
class VerifyModule {}

/** Every key the tools can ask for, so this run exercises them all; the permission gate itself is covered by the spec. */
const ALL_PERMISSIONS = ['customer-orders:read', 'purchase-orders:read', 'production-orders:read', 'finance:read'];

function show(title: string, value: unknown) {
  console.log(`\n=== ${title} ===`);
  console.log(JSON.stringify(value, null, 2).slice(0, 2600));
}

async function main() {
  const companyId = process.env.SOURCING_BOT_COMPANY_ID;
  if (!companyId) throw new Error('SOURCING_BOT_COMPANY_ID is not set.');

  const app = await NestFactory.createApplicationContext(VerifyModule, { logger: ['error', 'warn'] });
  const tools = app.get(AssistantBusinessToolsService);

  // A synthetic identity: this script never signs anyone in, it only
  // needs a companyId for the tenant transaction and a permission set to
  // get past the gate. `userId` is used for the transaction's audit
  // context only.
  const identity: ResolvedSourcingIdentity = {
    userId: process.env.VERIFY_USER_ID ?? '00000000-0000-0000-0000-000000000000',
    companyId,
    // Never used by these tools — the identity only carries it so Mini
    // App features that send a FILE have somewhere to send it.
    chatId: '0',
    fullName: 'verify-script',
    isAdmin: true,
    permissions: new Set(ALL_PERMISSIONS),
  };

  const orders: any = await tools.listOrders(identity);
  show('listOrders (відкриті)', orders);

  const firstNumber: string | undefined = orders.orders?.find((o: any) => o.number !== '(без номера)')?.number;
  if (firstNumber) {
    show(`getOrder("${firstNumber}")`, await tools.getOrder(identity, { order: firstNumber }));
    show(`getOrderShortages("${firstNumber}")`, await tools.getOrderShortages(identity, { order: firstNumber }));
    show(`getOrderMoney("${firstNumber}")`, await tools.getOrderMoney(identity, { order: firstNumber }));
  } else {
    console.log('\n(жодного відкритого замовлення з номером — деталі пропущено)');
  }

  show('listPurchaseOrders (відкриті)', await tools.listPurchaseOrders(identity));
  show('getProductionStatus', await tools.getProductionStatus(identity));

  // The refusal path, against the real database: a reader with no
  // finance key must get a sentence, not a number.
  const noMoney: ResolvedSourcingIdentity = { ...identity, permissions: new Set(['customer-orders:read']) };
  show('getOrderMoney без finance:read', await tools.getOrderMoney(noMoney, { order: firstNumber ?? 'x' }));

  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
