// Every Prisma model name that carries `companyId` (Phase 3 schema
// convention — see schema.prisma's header comment). Kept as an explicit
// list rather than derived reflectively, so adding a new tenant-scoped
// model to schema.prisma is a deliberate two-file change (schema + this
// list), not something that silently starts working (or silently doesn't)
// depending on Prisma's runtime metadata shape. Cross-check against this
// list whenever a new model is added in a later Phase 5 module.
export const TENANT_SCOPED_MODELS = new Set<string>([
  // Warehouse groups on the cost report (2026-12-19).
  'StockGroup',
  // Invoice reports (2026-12-19) — the report, the orders it covers and its lines.
  'InvoiceReport',
  'InvoiceReportOrder',
  'InvoiceReportLine',
  'Product',
  'CompanyUnit',
  'Supplier',
  'Warehouse',
  'WarehouseStock',
  'StockMovement',
  'InventorySession',
  'InventoryItem',
  'Assembly',
  'AssemblyComponent',
  'AssemblyVersion',
  'AssemblyVersionComponent',
  'ProductionStage',
  'ProductionOrder',
  'ProductionOrderPickListItem',
  'ProductionOrderStageEvent',
  'ProductionOrderWorker',
  'FinishedGood',
  'QcChecklistItem',
  'QcCheck',
  'QcCheckResult',
  'CustomerOrder',
  'CustomerOrderItem',
  'Shipment',
  'ShipmentItem',
  'PurchaseOrder',
  'PurchaseOrderItem',
  'Employee',
  'PayrollEntry',
  'CompanySettings',
  'CompanyBranding',
  'CompanyRequisites',
  'CompanyAiSettings',
  'PendingAiAction',
  'AiUsageLog',
  'CompanySubscription',
  'LegacyMigrationRun',
  'CompanyMembership',
  'Role',
  'RefreshToken',
  'AuditEvent',
  'CompanyFeatureFlagOverride',
  'FileAsset',
  'ImportJob',
  'ImportConnection',
  'ProductionScheduleSlot',
  'ProductionOrderStagePlan',
  'ProductSupplier',
  'AssemblySupplier',
  'StockReservation',
  'SubAssemblyReservation',
  'OrderMaterialRequirement',
  'DeliverySchedule',
  'DeliveryScheduleLine',
  'PurchaseOrderComment',
  'PurchaseOrderDocument',
  'PurchaseOrderDocumentOrder',
  'PurchaseOrderPayment',
  'PurchaseOrderExpense',
  'CustomerOrderDocument',
  'CustomerOrderPayment',
  'CustomerOrderExpense',
  'WorkTask',
  'WorkTaskItem',
  'ProductionExecution',
  'ProductionExecutionAllocation',
  'Team',
  'TeamMember',
  'PayrollPeriod',
  // Pre-existing, unrelated to the production-labor module — surfaced by
  // the new reverse-direction check below while investigating the same bug
  // class live in production (2026-08-25): actively used via
  // `prisma.tenant.supplierConnection`/`supplierInviteToken` in
  // suppliers.service.ts/delivery-schedules.service.ts, so every create
  // against them was failing in production exactly like Team's was.
  'SupplierConnection',
  'SupplierInviteToken',
  // Quotations module (2026-08-27/28)
  'Customer',
  'CompanyDocumentCounter',
  'QuotationTemplate',
  'Quotation',
  'QuotationVersion',
  'QuotationVersionItem',
  // PDF editor/library (2026-10-17)
  'PdfDocument',
  // Заявка на прорахунок постачальнику (2026-10-21)
  'PurchaseRequest',
  'PurchaseRequestItem',
  // Shipment-calculation module (2026-10-28)
  'TransportUnitType',
  // Load-plan module (2026-10-28)
  'LoadPlan',
  'LoadPlanTruck',
  'LoadPlanItem',
  'LoadPlanBoxPosition',
  // Multi-currency module (2026-10-29) — NOT NbuExchangeRate, which is
  // deliberately global/shared reference data, not tenant-scoped.
  'ExchangeRateOverride',
  // Cutting-stock optimization module (розкрій, 2026-10-31)
  'ProductCuttingSpec',
  'StockRemnant',
  'CuttingPlan',
  'CuttingPlanStock',
  'CuttingPlanCut',
  // Procurement sourcing bot (2026-11-09)
  'SourcingCategory',
  'SourcingCandidateSupplier',
  'SourcingOutreach',
  'SourcingNote',
  'SourcingPriceProposal',
  'SourcingAppAccessLog',
  // Заявка на видачу в цех (2026-12-12)
  'MaterialIssueRequest',
  'IncomingDocument',
  'ProductPriceChange',
  'MaterialIssueRequestLine',
]);
