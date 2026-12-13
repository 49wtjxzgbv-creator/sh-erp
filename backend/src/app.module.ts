import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { PrismaModule } from './prisma/prisma.module';
import { TenantContextMiddleware } from './common/middleware/tenant-context.middleware';
import { IdentityModule } from './modules/identity/identity.module';
import { TenancyModule } from './modules/tenancy/tenancy.module';
import { AuthorizationModule } from './modules/authorization/authorization.module';
import { AuditModule } from './modules/audit/audit.module';
import { FilesModule } from './modules/files/files.module';
import { PdfModule } from './modules/pdf/pdf.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { SettingsModule } from './modules/settings/settings.module';
import { InventoryModule } from './modules/inventory/inventory.module';
import { InvoiceStockImportModule } from './modules/inventory/invoice-stock-import/invoice-stock-import.module';
import { IncomingDocumentsModule } from './modules/inventory/incoming-documents/incoming-documents.module';
import { BomModule } from './modules/bom/bom.module';
import { CuttingModule } from './modules/cutting/cutting.module';
import { ProductionModule } from './modules/production/production.module';
import { ProcurementModule } from './modules/procurement/procurement.module';
import { FinanceModule } from './modules/finance/finance.module';
import { LogisticsModule } from './modules/logistics/logistics.module';
import { SalesModule } from './modules/sales/sales.module';
import { CustomersModule } from './modules/customers/customers.module';
import { QuotationsModule } from './modules/quotations/quotations.module';
import { HrModule } from './modules/hr/hr.module';
import { ReportsModule } from './modules/reports/reports.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { PlannerModule } from './modules/planner/planner.module';
import { SearchModule } from './modules/search/search.module';
import { AiModule } from './modules/ai/ai.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { BillingModule } from './modules/billing/billing.module';
import { UsersModule } from './modules/users/users.module';
import { HealthModule } from './modules/health/health.module';
import { SuperAdminModule } from './modules/super-admin/super-admin.module';
import { SupplierPortalModule } from './modules/supplier-portal/supplier-portal.module';
import { LegacyImportModule } from './modules/legacy-import/legacy-import.module';
import { LandingPageModule } from './modules/landing-page/landing-page.module';
import { TelegramBotModule } from './modules/telegram-bot/telegram-bot.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
        redact: ['req.headers.authorization'], // never log bearer tokens
      },
    }),
    /**
     * Per-IP baseline. Raised from 100/min on 2026-12-07 after it locked
     * real users out of the app: the office shares one NAT address, so that
     * budget was split across everyone behind it, and a single open of
     * `/sales/<id>` already issues several hundred requests (its own
     * `files/batch` fan-out) — 1024 legitimate requests were answered 429 in
     * one day, which is what "сайт не відкривається нормально" actually was.
     *
     * Deliberately still a real ceiling rather than removed: this only
     * relaxes the GLOBAL default. Every brute-forceable route keeps its own
     * much tighter `@Throttle` (login/registration at 5/min — see
     * `auth.controller.ts`, `supplier-portal-auth.controller.ts`), and those
     * per-route decorators override this, so authentication protection is
     * untouched by this number.
     */
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }]),
    ScheduleModule.forRoot(), // TelegramBotService's daily "хто ще нічого не подав" reminder (2026-10-01) — the only @Cron consumer in this backend so far
    PrismaModule,
    AuditModule,
    IdentityModule,
    AuthorizationModule,
    TenancyModule,
    FilesModule,
    PdfModule,
    CatalogModule,
    SettingsModule,
    InventoryModule,
    InvoiceStockImportModule,
    IncomingDocumentsModule,
    BomModule,
    CuttingModule,
    ProductionModule,
    ProcurementModule,
    FinanceModule,
    LogisticsModule,
    SalesModule,
    CustomersModule,
    QuotationsModule,
    HrModule,
    ReportsModule,
    DashboardModule,
    PlannerModule,
    SearchModule,
    AiModule,
    LegacyImportModule,
    NotificationsModule,
    BillingModule,
    UsersModule,
    HealthModule,
    SuperAdminModule,
    SupplierPortalModule,
    LandingPageModule,
    TelegramBotModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantContextMiddleware).forRoutes('*');
  }
}
