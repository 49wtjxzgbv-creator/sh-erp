import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module';
import { FilesModule } from '../files/files.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';
import { InvoiceReportsService } from './invoice-reports.service';
import { StockCostService } from './stock-cost.service';

@Module({
  imports: [FinanceModule, FilesModule], // FilesService — the invoice report reads the orders' own PDF attachments out of R2 // ExchangeRatesService — getWarehouseValuation converts each product's own-currency sellPriceEur to EUR before summing (2026-10-29 multi-currency)
  controllers: [ReportsController],
  providers: [ReportsService, InvoiceReportsService, StockCostService],
  exports: [ReportsService, InvoiceReportsService, StockCostService],
})
export class ReportsModule {}
