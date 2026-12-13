import type { CourseBlueprint, StepBlueprint, TrainingCourse } from './training-types';

/**
 * All 16 courses' content, built directly from the real-workflow audit
 * (not invented) — every `route` and `targetSelector` corresponds to a real
 * page/button that exists today (selectors are added as plain `data-tour`
 * attributes on those real elements, see the pages listed per course).
 *
 * Two deliberate, disclosed departures from the "ideal" 21-step workflow
 * the feature was requested against, because the real system doesn't work
 * that way:
 *  - There is no separate "Клієнт" entity — `CustomerOrder.clientName` is
 *    a free-text field. Course 05 teaches that field, not a customer page.
 *  - `FinishedGood` rows are created automatically the instant a batch is
 *    started (`POST production-orders/:id/start`), BEFORE any stage work —
 *    not after "виготовлення" as the original step order assumed. Course
 *    09/14 teach the real order.
 */

const catalog: StepBlueprint[] = [
  {
    id: 'catalog-open-new',
    route: '/catalog',
    targetSelector: 'catalog-new-button',
    mode: 'demo',
  },
  {
    id: 'catalog-form-fields',
    route: '/catalog/new',
    targetSelector: 'catalog-form-article',
    mode: 'demo',
  },
  {
    id: 'catalog-practice-create',
    route: '/catalog/new',
    targetSelector: 'catalog-form-save',
    mode: 'practice',
    checkpoint: { type: 'route', route: '/catalog/' },
    sandboxEntity: 'product',
  },
];

const bom: StepBlueprint[] = [
  {
    id: 'bom-open-new',
    route: '/bom',
    targetSelector: 'bom-new-button',
    mode: 'demo',
  },
  {
    id: 'bom-components-tab',
    route: '/bom',
    mode: 'demo',
  },
  {
    id: 'bom-availability-tab',
    route: '/bom',
    mode: 'demo',
  },
];

const warehouse: StepBlueprint[] = [
  {
    id: 'inventory-levels',
    route: '/inventory',
    targetSelector: 'inventory-levels-table',
    mode: 'demo',
  },
  {
    id: 'inventory-record-movement',
    route: '/inventory',
    targetSelector: 'inventory-record-movement-button',
    mode: 'demo',
  },
];

const orderClient: StepBlueprint[] = [
  {
    id: 'client-is-a-field',
    route: '/sales/new',
    targetSelector: 'sales-form-client-name',
    mode: 'demo',
  },
];

const salesOrder: StepBlueprint[] = [
  {
    id: 'sales-open-new',
    route: '/sales',
    targetSelector: 'sales-new-button',
    mode: 'demo',
  },
  {
    id: 'sales-planned-dates',
    route: '/sales/new',
    targetSelector: 'sales-form-planned-dates',
    mode: 'demo',
  },
  {
    id: 'sales-practice-create',
    route: '/sales/new',
    targetSelector: 'sales-form-save',
    mode: 'practice',
    checkpoint: { type: 'route', route: '/sales/' },
    sandboxEntity: 'customerOrder',
  },
];

const giveToProduction: StepBlueprint[] = [
  {
    id: 'give-to-production-button',
    route: '/sales',
    mode: 'demo',
  },
];

const production: StepBlueprint[] = [
  {
    id: 'production-order-created',
    route: '/production',
    targetSelector: 'production-new-button',
    mode: 'demo',
  },
  {
    id: 'production-start',
    route: '/production',
    mode: 'demo',
  },
];

const stages: StepBlueprint[] = [
  {
    id: 'stages-catalogue',
    route: '/production/stages',
    targetSelector: 'production-stages-list',
    mode: 'demo',
  },
  {
    id: 'stages-advance',
    route: '/production',
    mode: 'demo',
  },
];

const planner: StepBlueprint[] = [
  {
    id: 'planner-overview',
    route: '/planner',
    targetSelector: 'planner-board',
    mode: 'demo',
  },
  {
    id: 'planner-kpi',
    route: '/planner',
    targetSelector: 'planner-kpi-bar',
    mode: 'demo',
  },
  {
    id: 'planner-drilldown',
    route: '/planner',
    targetSelector: 'planner-problems-panel',
    mode: 'demo',
  },
  {
    id: 'planner-scales',
    route: '/planner',
    targetSelector: 'planner-scale-buttons',
    mode: 'demo',
  },
];

const procurement: StepBlueprint[] = [
  {
    id: 'procurement-open-new',
    route: '/procurement',
    targetSelector: 'procurement-new-button',
    mode: 'demo',
  },
  {
    id: 'procurement-practice-create',
    route: '/procurement/new',
    targetSelector: 'procurement-form-save',
    mode: 'practice',
    checkpoint: { type: 'route', route: '/procurement/' },
  },
];

const receiving: StepBlueprint[] = [
  {
    id: 'procurement-receive',
    route: '/procurement',
    mode: 'demo',
  },
];

const finishedGoods: StepBlueprint[] = [
  {
    id: 'finished-goods-list',
    route: '/production/finished-goods',
    targetSelector: 'finished-goods-list',
    mode: 'demo',
  },
  {
    id: 'finished-goods-qc',
    route: '/production/finished-goods',
    mode: 'demo',
  },
];

const shipments: StepBlueprint[] = [
  {
    id: 'shipments-open-new',
    route: '/sales/shipments',
    targetSelector: 'shipments-new-button',
    mode: 'demo',
  },
  {
    id: 'shipments-deliver',
    route: '/sales/shipments',
    mode: 'demo',
  },
];

const completion: StepBlueprint[] = [
  {
    id: 'order-complete-button',
    route: '/sales',
    mode: 'demo',
  },
];

// План завантаження (2026-10-30) — reached only from a specific order's own
// card (`/sales/:id/load-plan`), a dynamic route this engine can't deep-link
// into generically (same constraint documented in this file's own header
// comment re: Клієнт/Готова продукція). Every step below routes to the
// `/sales` list instead, same "describe the detail-page action from the
// list page" pattern already used by production-start/procurement-receive/
// shipments-deliver — no targetSelector, since nothing load-plan-specific
// lives on `/sales` itself to spotlight.
const loadPlan: StepBlueprint[] = [
  {
    id: 'load-plan-open',
    route: '/sales',
    mode: 'demo',
  },
  {
    id: 'load-plan-add-item',
    route: '/sales',
    mode: 'demo',
  },
  {
    id: 'load-plan-views',
    route: '/sales',
    mode: 'demo',
  },
  {
    id: 'load-plan-drag',
    route: '/sales',
    mode: 'demo',
  },
];

// Решта модулів (2026-10-30 gap-fill) — усі демо-only: жоден з них не має
// реального "створити й перейти на успіху" сценарію, під який можна чесно
// завести checkpoint (Комерційні пропозиції технічно мають форму створення,
// але `sandboxEntity` ще не підтримує тип «quotation» — лишати непримітну
// тестову пропозицію в проді без способу її прибрати гірше, ніж просто не
// робити тут практичний крок).

const productionPlan: StepBlueprint[] = [
  {
    id: 'production-plan-overview',
    route: '/production-plan',
    targetSelector: 'production-plan-table',
    mode: 'demo',
  },
];

const quotations: StepBlueprint[] = [
  {
    id: 'quotations-overview',
    route: '/quotations',
    targetSelector: 'quotations-new-button',
    mode: 'demo',
  },
];

const finance: StepBlueprint[] = [
  {
    id: 'finance-overview',
    route: '/finance',
    targetSelector: 'finance-tabs',
    mode: 'demo',
  },
];

const hr: StepBlueprint[] = [
  {
    id: 'hr-employees',
    route: '/hr',
    targetSelector: 'hr-new-employee-button',
    mode: 'demo',
  },
  {
    id: 'hr-teams-payroll',
    route: '/hr',
    mode: 'demo',
  },
];

const reports: StepBlueprint[] = [
  {
    id: 'reports-reorder',
    route: '/reports',
    targetSelector: 'reports-reorder-table',
    mode: 'demo',
  },
];

const aiAssistant: StepBlueprint[] = [
  {
    id: 'ai-help',
    route: '/ai',
    targetSelector: 'ai-help-card',
    mode: 'demo',
  },
];

const extractBom: StepBlueprint[] = [
  {
    id: 'extract-bom-intro',
    route: '/bom',
    targetSelector: 'bom-extract-button',
    mode: 'demo',
  },
  {
    id: 'extract-bom-upload',
    route: '/bom/extract',
    targetSelector: 'bom-extract-upload-card',
    mode: 'demo',
  },
];

const billing: StepBlueprint[] = [
  {
    id: 'billing-plans',
    route: '/billing',
    targetSelector: 'billing-plans-grid',
    mode: 'demo',
  },
];

const transportTypes: StepBlueprint[] = [
  {
    id: 'transport-types-create',
    route: '/sales/transport-types',
    targetSelector: 'transport-types-new-form',
    mode: 'demo',
  },
];

const cutting: StepBlueprint[] = [
  {
    id: 'cutting-overview',
    route: '/cutting',
    targetSelector: 'cutting-products-table',
    mode: 'demo',
  },
  {
    id: 'cutting-enable-spec',
    route: '/catalog',
    mode: 'demo',
  },
  {
    id: 'cutting-bom-dimensions',
    route: '/bom',
    mode: 'demo',
  },
  {
    id: 'cutting-adhoc-open',
    route: '/cutting',
    targetSelector: 'cutting-adhoc-button',
    mode: 'demo',
  },
  {
    id: 'cutting-adhoc-materials',
    route: '/cutting/new',
    targetSelector: 'adhoc-material-mode-toggle',
    mode: 'demo',
  },
  {
    id: 'cutting-execute',
    route: '/cutting',
    mode: 'demo',
  },
];

function course(id: string, requires: string | null, steps: StepBlueprint[]): CourseBlueprint {
  return { id, requires, steps };
}


/*
 * Комірникова частина навчання (2026-12-13 — "зроби навчання бо зараз
 * там навчання з адміністратора"). Усе вище — кабінетна робота:
 * каталог, специфікації, замовлення, виробництво, фінанси. Комірник
 * нічого з того не бачить у своєму меню, тож і вчити її цього — марно.
 *
 * Ці курси йдуть по її реальному дню: що прийшло, що треба зібрати, що
 * оприбуткувати, що порахувати. Кожен route — сторінка, яка у неї
 * справді є (перевірено проти набору прав ролі Storekeeper).
 */
const warehouseDesk: StepBlueprint[] = [
  { id: 'wh-desk-overview', route: '/dashboard', mode: 'demo' },
  { id: 'wh-desk-cards', route: '/dashboard', mode: 'demo' },
  { id: 'wh-desk-menu', route: '/dashboard', targetSelector: 'sidebar-nav', mode: 'demo' },
];

const warehouseIssueRequests: StepBlueprint[] = [
  { id: 'wh-issue-list', route: '/inventory/issue-requests', mode: 'demo' },
  { id: 'wh-issue-open', route: '/inventory/issue-requests', mode: 'demo' },
  { id: 'wh-issue-picked', route: '/inventory/issue-requests', mode: 'demo' },
  { id: 'wh-issue-confirm', route: '/inventory/issue-requests', mode: 'demo' },
  { id: 'wh-issue-print', route: '/inventory/issue-requests', mode: 'demo' },
];

const warehouseIncomingDocuments: StepBlueprint[] = [
  { id: 'wh-docs-list', route: '/inventory/incoming-documents', mode: 'demo' },
  { id: 'wh-docs-receive', route: '/inventory/incoming-documents', mode: 'demo' },
  { id: 'wh-docs-processed', route: '/inventory/incoming-documents', mode: 'demo' },
];

const warehouseInvoiceImport: StepBlueprint[] = [
  { id: 'wh-invoice-upload', route: '/inventory/invoice-import', mode: 'demo' },
  { id: 'wh-invoice-check', route: '/inventory/invoice-import', mode: 'demo' },
  { id: 'wh-invoice-apply', route: '/inventory/invoice-import', mode: 'demo' },
  { id: 'wh-invoice-labels', route: '/inventory/invoice-import', mode: 'demo' },
];

const warehouseManualReceive: StepBlueprint[] = [
  { id: 'wh-receive-when', route: '/inventory/receive', mode: 'demo' },
  { id: 'wh-receive-lines', route: '/inventory/receive', mode: 'demo' },
];

const warehouseStock: StepBlueprint[] = [
  { id: 'wh-stock-columns', route: '/inventory', mode: 'demo' },
  { id: 'wh-stock-filters', route: '/inventory', mode: 'demo' },
  { id: 'wh-stock-movement', route: '/inventory', mode: 'demo' },
  { id: 'wh-stock-history', route: '/inventory/movements', mode: 'demo' },
];

const warehouseStockTake: StepBlueprint[] = [
  { id: 'wh-session-start', route: '/inventory/sessions', mode: 'demo' },
  { id: 'wh-session-count', route: '/inventory/sessions', mode: 'demo' },
  { id: 'wh-session-complete', route: '/inventory/sessions', mode: 'demo' },
];

const warehouseLabels: StepBlueprint[] = [
  { id: 'wh-labels-open', route: '/catalog', mode: 'demo' },
  { id: 'wh-labels-size', route: '/catalog', mode: 'demo' },
  { id: 'wh-labels-print', route: '/catalog', mode: 'demo' },
];

const warehouseDeliveries: StepBlueprint[] = [
  { id: 'wh-expected-list', route: '/inventory/expected', mode: 'demo' },
  { id: 'wh-expected-receive', route: '/inventory/expected', mode: 'demo' },
];

export const COURSE_BLUEPRINTS: CourseBlueprint[] = [
  course('basics', null, [
    {
      id: 'basics-welcome',
      route: '/dashboard',
      mode: 'demo',
    },
    {
      id: 'basics-sidebar',
      route: '/dashboard',
      targetSelector: 'sidebar-nav',
      mode: 'demo',
    },
  ]),
  course('catalog', 'products:write', catalog),
  course('bom', 'assemblies:read', bom),
  // 04 is the office person's stock overview; the warehouse itself gets
  // the deeper «Склад 06 — Залишки і рух» instead of both (2026-12-13).
  course('warehouse', 'customer-orders:read', warehouse),
  course('client', 'customer-orders:manage', orderClient),
  course('sales-order', 'customer-orders:manage', salesOrder),
  course('planning', 'customer-orders:manage', [orderClient[0], salesOrder[1]]),
  course('give-to-production', 'customer-orders:manage', giveToProduction),
  course('production-orders', 'production-orders:read', production),
  course('stages', 'production-orders:read', stages),
  course('planner', 'planner:read', planner),
  course('procurement', 'purchase-orders:manage', procurement),
  // Приймання from the procurement side; the warehouse has its own
  // «Склад 09 — Очікувані поставки» covering the same act from her screen.
  course('receiving', 'purchase-orders:manage', receiving),
  course('finished-goods', 'finished-goods:read', finishedGoods),
  // `:manage`, not `:read` — the course teaches creating a shipment and
  // marking it delivered, and read-only roles can do neither.
  course('shipments', 'shipments:manage', shipments),
  course('full-cycle', 'customer-orders:manage', [
      ...orderClient,
      ...salesOrder.filter((s) => s.mode === 'demo'),
      ...giveToProduction,
      ...production,
      ...stages,
      ...procurement.filter((s) => s.mode === 'demo'),
      ...receiving,
      ...finishedGoods,
      ...shipments,
      ...completion,
    ],
  ),
  course('load-plan', 'customer-orders:read', loadPlan),
  course('transport-types', 'customer-orders:manage', transportTypes),
  course('quotations', 'quotations:read', quotations),
  course('production-plan', 'production-orders:read', productionPlan),
  course('finance', 'finance:read', finance),
  course('hr', 'employees:manage', hr),
  course('reports', 'reports:read', reports),
  course('ai-assistant', 'ai:use', aiAssistant),
  course('billing', 'company:billing', billing),
  course('extract-bom', 'assemblies:read', extractBom),
  /* Комірникова гілка — див. коментар біля warehouseDesk. */
  course('wh-desk', 'stock:read', warehouseDesk),
  course('wh-issue-requests', 'stock:read', warehouseIssueRequests),
  course('wh-incoming-documents', 'stock:read', warehouseIncomingDocuments),
  course('wh-invoice-import', 'stock:adjust', warehouseInvoiceImport),
  course('wh-manual-receive', 'stock:adjust', warehouseManualReceive),
  course('wh-stock', 'stock:read', warehouseStock),
  course('wh-stock-take', 'inventory-sessions:manage', warehouseStockTake),
  course('wh-labels', 'products:read', warehouseLabels),
  course('wh-deliveries', 'purchase-orders:receive', warehouseDeliveries),
  course('cutting', 'cutting:read', cutting),
];

/**
 * Blueprint + translated copy = the course the engine actually runs.
 *
 * Copy lives in `messages/*.json` under `trainingCourses` rather than in
 * this file (2026-12-13 — "переклади все на 4 мови"): it used to be
 * Ukrainian-only string literals here, which meant a Polish or German
 * user got a Ukrainian lesson inside an otherwise translated app.
 *
 * `has` filters by what the person can actually do. A course whose
 * screens are not in their menu is not a lesson, it is a tour of a
 * locked door — the storekeeper had 27 of those and nothing of her own.
 */
export function buildCourses(
  t: (key: string) => string,
  has: (permission: string) => boolean,
): TrainingCourse[] {
  return COURSE_BLUEPRINTS.filter((blueprint) => !blueprint.requires || has(blueprint.requires)).map((blueprint) => ({
    id: blueprint.id,
    title: t(`course.${blueprint.id}.title`),
    description: t(`course.${blueprint.id}.description`),
    steps: blueprint.steps.map((step) => ({
      ...step,
      title: t(`step.${step.id}.title`),
      what: t(`step.${step.id}.what`),
      why: t(`step.${step.id}.why`),
      ...(step.mode === 'practice' ? { instruction: t(`step.${step.id}.instruction`) } : {}),
    })),
  }));
}
