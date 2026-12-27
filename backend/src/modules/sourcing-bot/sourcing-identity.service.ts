import { Injectable, Logger } from '@nestjs/common';
import { SourcingBotPrismaService } from '../../prisma/sourcing-bot-prisma.service';

/** Reused rather than inventing a new permission — "who can manage purchase orders" is a reasonable proxy for "procurement staff trusted to add a new candidate supplier" in this company's role setup. */
const ADMIN_PERMISSION_KEY = 'purchase-orders:manage';

/**
 * This bot's sourcing data lives entirely in ONE company (2026-11-09 user
 * correction: "ми все це робимо тільки для компанії 131313" — this
 * company's own ERP spans several legally-separate businesses sharing one
 * installation, and a staff member can easily hold membership in more than
 * one of them). Rather than guessing a companyId from "how many
 * memberships does this user have" (fragile — breaks the moment a sourcing
 * team member also happens to have access to an unrelated company), this
 * checks for a membership specifically in THIS configured company,
 * ignoring any others the user may also belong to.
 */
function getTargetCompanyId(): string {
  const id = process.env.SOURCING_BOT_COMPANY_ID;
  if (!id) throw new Error('SOURCING_BOT_COMPANY_ID is not set.');
  return id;
}

export interface ResolvedSourcingIdentity {
  userId: string;
  companyId: string;
  /**
   * The Telegram chat this identity was resolved from — which for a 1:1
   * bot chat is also the Telegram user id.
   *
   * Carried on the identity (2026-12-27 — "зроби можливість друкувати
   * пдф оцінку складу в додатку телеграм") because a Mini App request
   * may need to send the person a FILE, and Telegram has no way to
   * deliver one into the Mini App itself — it goes to the chat. The
   * guard already resolves by this value, so passing it along costs
   * nothing and saves every such feature a second lookup.
   */
  chatId: string;
  fullName: string;
  isAdmin: boolean;
  /**
   * Every permission key this user's role carries, exactly as the main
   * ERP spells them ('customer-orders:read', 'finance:read', ...).
   *
   * Added 2026-12-15, for the assistant's business tools: until then this
   * identity carried one boolean, so a tool could only be open to
   * everyone or to "admins". That is not good enough once the assistant
   * can read orders, costs and money — a storekeeper paired with the bot
   * would have seen the company's finances through a chat window while
   * the finance SCREEN stayed closed to them. Each tool is now gated on
   * the same key its screen uses, so the two can never disagree.
   *
   * A Set, because the only operation anyone performs on it is a
   * membership test, and `has` says that plainly.
   */
  permissions: ReadonlySet<string>;
}

/**
 * Identity resolution shared by BOTH the bot's chat FSM
 * (`SourcingBotService`) and the Mini App's HTTP API
 * (`TelegramWebAppAuthGuard`) — extracted (2026-11-10, "веб версію як
 * застосунок") from what used to be `SourcingBotService#resolveIdentity`
 * so the two entry points can never drift out of sync on "who counts as
 * paired, in which company, with how much access." Both run in the SAME
 * process (see `main.ts`'s header comment), so this one injectable
 * instance's in-memory cache is naturally shared between a chat message
 * and an API call from the same paired user.
 */
@Injectable()
export class SourcingIdentityService {
  private readonly logger = new Logger(SourcingIdentityService.name);
  private readonly cache = new Map<string, ResolvedSourcingIdentity>();

  constructor(private readonly pairingPrisma: SourcingBotPrismaService) {}

  /** `chatId` doubles as the Telegram user id as a string — true for any private 1:1 chat with this bot, which is the only kind this bot ever has. */
  async resolveByChatId(chatId: string): Promise<ResolvedSourcingIdentity | null> {
    const cached = this.cache.get(chatId);
    if (cached) return cached;

    const user = await this.pairingPrisma.user.findFirst({ where: { sourcingBotChatId: chatId } });
    if (!user) return null;

    const companyId = getTargetCompanyId();
    const membership = await this.pairingPrisma.companyMembership.findFirst({ where: { userId: user.id, companyId } });
    if (!membership) {
      this.logger.warn(`User ${user.id} has no membership in the configured sourcing-bot company ${companyId}.`);
      return null;
    }
    const role = await this.pairingPrisma.role.findUnique({
      where: { id: membership.roleId },
      include: { permissions: { include: { permission: true } } },
    });
    const permissions = new Set((role?.permissions ?? []).map((rp) => rp.permission.key));
    const isAdmin = permissions.has(ADMIN_PERMISSION_KEY);

    const identity: ResolvedSourcingIdentity = { userId: user.id, companyId, chatId, fullName: user.fullName, isAdmin, permissions };
    this.cache.set(chatId, identity);
    return identity;
  }

  invalidate(chatId: string): void {
    this.cache.delete(chatId);
  }
}
