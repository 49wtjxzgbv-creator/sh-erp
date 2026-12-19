import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Patch, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequestUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { MonthlyProductionRollupQueryDto, ReorderSuggestionsQueryDto } from './dto/report-queries.dto';
import { ReportsService } from './reports.service';
import { CreateInvoiceReportDto, UpdateInvoiceReportDto } from './dto/invoice-report.dto';
import { AssignStockGroupDto, CreateStockGroupDto, StockCostPdfDto } from './dto/stock-group.dto';
import { InvoiceReportsService } from './invoice-reports.service';
import { StockCostService } from './stock-cost.service';

@ApiTags('reports')
@Controller({ path: 'reports', version: '1' })
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly invoiceReports: InvoiceReportsService,
    private readonly stockCost: StockCostService,
  ) {}

  /**
   * The warehouse at cost, grouped either by its own groups («Короба»,
   * «Метизи») or by supplier (2026-12-19). `reports:valuation` and not
   * plain `reports:read`: this is what the stock is worth, the same
   * sensitivity the existing valuation report is already behind.
   */
  @Get('stock-cost')
  @RequirePermissions('reports:valuation')
  @ApiOperation({ summary: 'Stock at cost, by stock group or by supplier, each group expanding to its items.' })
  async warehouseAtCost(@CurrentUser() user: RequestUser, @Query('groupBy') groupBy?: string) {
    return this.stockCost.getStockCost(user, groupBy === 'supplier' ? 'supplier' : 'group');
  }

  @Get('reorder-suggestions')
  @RequirePermissions('reports:read')
  @ApiOperation({ summary: 'Products whose (qty - reserved) is below 2× minQty, worst shortfall first (Phase 1 §3.6).' })
  async reorderSuggestions(@CurrentUser() user: RequestUser, @Query() query: ReorderSuggestionsQueryDto) {
    return this.reportsService.getReorderSuggestions(user, query);
  }

  @Get('warehouse-valuation')
  @RequirePermissions('reports:valuation')
  @ApiOperation({ summary: 'Stock valuation across all 5 legacy price fields, grouped by category — admin-only (Phase 1 §5).' })
  async warehouseValuation(@CurrentUser() user: RequestUser) {
    return this.reportsService.getWarehouseValuation(user);
  }

  @Get('monthly-production-rollup')
  @RequirePermissions('reports:read')
  @ApiOperation({ summary: 'Completed production orders grouped by assembly over a date range (defaults to the current month).' })
  async monthlyProductionRollup(@CurrentUser() user: RequestUser, @Query() query: MonthlyProductionRollupQueryDto) {
    return this.reportsService.getMonthlyProductionRollup(user, query);
  }

  // ---------------------------------------------------------------------
  // Invoice reports (2026-12-19) — "обирати замовлення для яких він
  // потрібен і мати можливість редагувати цей звіт".
  //
  // `customer-orders:read` alongside `reports:read` on every route: the
  // sheet is built out of the orders' own attachments, so seeing it is
  // seeing their documents.
  // ---------------------------------------------------------------------

  @Get('invoice-reports')
  @RequirePermissions('reports:read', 'customer-orders:read')
  @ApiOperation({ summary: 'Saved invoice reports, most recently touched first.' })
  async listInvoiceReports(@CurrentUser() user: RequestUser) {
    return this.invoiceReports.list(user);
  }

  @Get('invoice-reports/:id')
  @RequirePermissions('reports:read', 'customer-orders:read')
  @ApiOperation({ summary: 'One report with its orders and every extracted line.' })
  async getInvoiceReport(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoiceReports.get(user, id);
  }

  @Post('invoice-reports')
  @RequirePermissions('reports:read', 'customer-orders:read')
  @ApiOperation({ summary: 'Create a report: reads the chosen orders\' PDF attachments and extracts the Stuertz invoices.' })
  async createInvoiceReport(@CurrentUser() user: RequestUser, @Body() dto: CreateInvoiceReportDto) {
    return this.invoiceReports.create(user, dto);
  }

  @Patch('invoice-reports/:id')
  @RequirePermissions('reports:read', 'customer-orders:read')
  @ApiOperation({ summary: 'Edit the report — its name, language, order sequence and lines.' })
  async updateInvoiceReport(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateInvoiceReportDto,
  ) {
    return this.invoiceReports.update(user, id, dto);
  }

  @Post('invoice-reports/:id/refresh')
  @RequirePermissions('reports:read', 'customer-orders:read')
  @ApiOperation({ summary: 'Re-read the attachments and fold in anything new, keeping every manual edit.' })
  async refreshInvoiceReport(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoiceReports.refresh(user, id);
  }

  @Delete('invoice-reports/:id')
  @RequirePermissions('reports:read', 'customer-orders:read')
  @ApiOperation({ summary: 'Delete a saved report.' })
  async deleteInvoiceReport(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.invoiceReports.remove(user, id);
  }

  @Get('invoice-reports/:id/pdf')
  @RequirePermissions('reports:read', 'customer-orders:read')
  @ApiOperation({ summary: 'The printable sheet, in the report\'s own language.' })
  async invoiceReportPdf(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const { pdf, filename } = await this.invoiceReports.renderPdf(user, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(pdf);
  }

  // ---------------------------------------------------------------------
  // Stock groups (2026-12-19) — reading is part of the valuation, but
  // changing which group a product sits in edits the product itself, so
  // the writes carry `products:write` as well.
  // ---------------------------------------------------------------------

  @Get('stock-groups')
  @RequirePermissions('reports:valuation')
  @ApiOperation({ summary: 'The warehouse groups, with how many products each holds.' })
  async listStockGroups(@CurrentUser() user: RequestUser) {
    return this.stockCost.listGroups(user);
  }

  @Post('stock-groups')
  @RequirePermissions('reports:valuation', 'products:write')
  @ApiOperation({ summary: 'Create a group.' })
  async createStockGroup(@CurrentUser() user: RequestUser, @Body() dto: CreateStockGroupDto) {
    return this.stockCost.createGroup(user, dto.name);
  }

  @Patch('stock-groups/:id')
  @RequirePermissions('reports:valuation', 'products:write')
  @ApiOperation({ summary: 'Rename a group.' })
  async renameStockGroup(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateStockGroupDto,
  ) {
    return this.stockCost.renameGroup(user, id, dto.name);
  }

  @Delete('stock-groups/:id')
  @RequirePermissions('reports:valuation', 'products:write')
  @ApiOperation({ summary: "Delete a group — its products drop into «Без групи», none are hidden." })
  async deleteStockGroup(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.stockCost.deleteGroup(user, id);
  }

  @Post('stock-groups/assign')
  @RequirePermissions('reports:valuation', 'products:write')
  @ApiOperation({ summary: 'Move products into a group, or out of every group with a null id.' })
  async assignStockGroup(@CurrentUser() user: RequestUser, @Body() dto: AssignStockGroupDto) {
    return this.stockCost.assignProducts(user, dto.productIds, dto.stockGroupId ?? null);
  }

  /**
   * POST and not GET: the selection can be a few hundred product ids,
   * which a query string carries badly.
   */
  @Post('stock-cost/pdf')
  @RequirePermissions('reports:valuation')
  @ApiOperation({ summary: 'The stock cost sheet as a PDF, narrowed to the chosen groups and products.' })
  async stockCostPdf(@CurrentUser() user: RequestUser, @Body() dto: StockCostPdfDto, @Res() res: Response) {
    const { pdf, filename } = await this.stockCost.renderPdf(user, {
      groupBy: dto.groupBy === 'supplier' ? 'supplier' : 'group',
      groupKeys: dto.groupKeys,
      productIds: dto.productIds,
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.send(pdf);
  }
}
