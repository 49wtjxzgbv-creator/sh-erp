'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  LayoutDashboard,
  Package,
  Settings,
  Warehouse,
  ListTree,
  Factory,
  ClipboardCheck,
  ClipboardList,
  Truck,
  Wallet,
  ShoppingCart,
  FileText,
  FileSignature,
  Users,
  BarChart3,
  Sparkles,
  Bell,
  CreditCard,
  ShieldCheck,
  CalendarClock,
  GraduationCap,
  X,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  Scissors,
  FileUp,
  PackagePlus,
  ListChecks,
  Inbox,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useMobileNav } from '@/components/domain/shell/mobile-nav-context';
import { useMyPermissions } from '@/lib/hooks/use-roles';
import { useOpenMaterialIssueRequestCount } from '@/lib/hooks/use-material-issue-requests';
import { useNewIncomingDocumentCount } from '@/lib/hooks/use-incoming-documents';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Logo } from '@/components/domain/shell/logo';

/**
 * One entry per backend module (Phase 2 §26 roadmap order). Routes not yet
 * built (frontend Tasks 43-52) still appear here so the nav is stable and
 * complete from the first authenticated-shell task — they 404 until their
 * module task lands, same as any in-progress multi-page app.
 */
/*
 * Every module entry carries the permission its own pages need
 * (2026-12-12 — "забери все не потрібне для неї бокове меню: розкрій,
 * специфікація, пдф і так далі").
 *
 * Thirteen of these used to have no gate at all, so a warehouse-only
 * user saw the full menu and discovered the limits of their role one
 * 403 at a time. The permission on each line is the one the module's
 * own routes already require on the backend — this hides an entry point
 * nobody could use, it does not invent new access rules.
 *
 * Still deliberately ungated: /dashboard (summary counts, ungated on the
 * backend too), /notifications, /training and /settings — personal or
 * global, every member has them.
 */
export const NAV_ITEMS = [
  // A company-wide summary (counts, low stock, open orders) — a manager's
  // view, not a warehouse one. `/dashboard` itself bounces a role without
  // this key to Склад, so nobody lands on a page they cannot navigate to.
  /*
   * Two audiences on one route (2026-12-13): the manager's company-wide
   * summary on `reports:read`, the warehouse's own worklist on
   * `stock:read` (components/domain/dashboard/warehouse-dashboard.tsx).
   * Before this the storekeeper had no landing page at all — login
   * bounced her straight into Склад.
   */
  { href: '/dashboard', labelKey: 'dashboard', icon: LayoutDashboard, permissionAnyOf: ['reports:read', 'stock:read'] },
  // Lists customer orders (ProductionPlanOrdersList -> useCustomerOrders).
  { href: '/production-plan', labelKey: 'productionPlan', icon: ClipboardCheck, permission: 'customer-orders:read' },
  { href: '/planner', labelKey: 'planner', icon: CalendarClock, permission: 'planner:read' },
  { href: '/catalog', labelKey: 'catalog', icon: Package, permission: 'products:read' },
  { href: '/bom', labelKey: 'bom', icon: ListTree, permission: 'assemblies:read' },
  { href: '/cutting', labelKey: 'cutting', icon: Scissors, permission: 'cutting:read' },
  { href: '/inventory', labelKey: 'inventory', icon: Warehouse, permission: 'stock:read' },
  /*
   * A top-level entry even though it is also a tab inside Склад
   * (2026-12-12 — "додай йому в меню окремо вкладку заявки в цех"). For
   * a storekeeper this is not one warehouse screen among nine, it is the
   * work: the list of what the shop is waiting for. Same route either
   * way, so nothing is duplicated except the way in.
   */
  { href: '/inventory/issue-requests', labelKey: 'issueRequests', icon: ClipboardList, permission: 'stock:read', badge: 'open-issue-requests', hideIfAnyOf: ['customer-orders:manage'] },
  /*
   * Three more warehouse jobs with their own way in (2026-12-13 — "зроби
   * в комірника окремо в боковому меню також імпорт накладної та
   * оприбуткувати вручну та інвентаризація"). All three are tabs inside
   * Склад as well; for a storekeeper they are not screens buried one
   * level down, they are the day's work.
   *
   * `hideIfAnyOf` is how they stay the STOREKEEPER's menu (2026-12-13 —
   * "йой ти додав в меню адміністратора пункти які в меню комірника").
   * An admin holds every warehouse permission, so a permission gate
   * alone put all four in their menu too, where they are clutter: an
   * admin reaches these occasionally, from the tabs inside Склад. The
   * screens themselves stay open to them — this hides the shortcut, not
   * the access.
   */
  /*
   * The same screen, under the name it has for whoever runs the orders
   * (2026-12-13 — "в адміна просто додай пункт заявка комірнику"). They
   * do not work the заявки, they RAISE them, so one entry is all their
   * menu needs — «Нова заявка» on that page offers both ways to form
   * one. The two items are mutually exclusive by permission, so only
   * ever one of them is in the menu.
   */
  { href: '/inventory/issue-requests', labelKey: 'issueRequestForStorekeeper', icon: ClipboardList, permission: 'customer-orders:manage' },
  { href: '/inventory/invoice-import', labelKey: 'invoiceImport', icon: FileUp, permission: 'stock:adjust', hideIfAnyOf: ['customer-orders:manage'] },
  /*
   * Вхідні документи — накладні та інвойси, надіслані комірнику
   * (2026-12-13). One screen, two ways in, same split as заявки above:
   * the warehouse WORKS the list (badge included, since a document nobody
   * opened is work waiting), procurement SENDS into it. Hidden from each
   * other by the broader right the other side holds, so neither menu
   * carries the other's shortcut.
   */
  { href: '/inventory/incoming-documents', labelKey: 'incomingDocuments', icon: Inbox, permission: 'stock:read', badge: 'new-incoming-documents', hideIfAnyOf: ['purchase-orders:manage'] },
  /*
   * For whoever runs the orders this hangs UNDER «Заявка комірнику»
   * (2026-12-13 — "зроби в адміністратора накладні комірнику як підменю
   * до заявка комірнику"): both entries are the same errand — handing
   * the warehouse something to act on — so one of them is the heading
   * and the other sits beneath it, rather than two flat lines competing
   * in a long menu. `under` carries the parent's labelKey, not its href:
   * the two storekeeper/admin variants of a screen share an href.
   *
   * For the storekeeper it stays a top-level entry of its own (above):
   * there the two lists are separate daily jobs, not one errand.
   */
  { href: '/inventory/incoming-documents', labelKey: 'incomingDocumentsForStorekeeper', icon: Inbox, permission: 'purchase-orders:manage', under: 'issueRequestForStorekeeper' },
  { href: '/inventory/receive', labelKey: 'receiveStock', icon: PackagePlus, permission: 'stock:adjust', hideIfAnyOf: ['customer-orders:manage'] },
  { href: '/inventory/sessions', labelKey: 'inventorySessions', icon: ListChecks, permission: 'inventory-sessions:manage', hideIfAnyOf: ['customer-orders:manage'] },
  { href: '/quotations', labelKey: 'quotations', icon: FileText, permission: 'quotations:read' },
  { href: '/sales', labelKey: 'sales', icon: ShoppingCart, permission: 'customer-orders:read' },
  /*
   * `:manage`, not `:read` (2026-12-12 — "забери також в комірника
   * дашборд закупівлі аі асистента"). A storekeeper keeps
   * `purchase-orders:read` + `:receive` so booking a delivery in still
   * works — they reach the order from Склад → «Очікується від
   * постачальника», which is their natural entry point anyway — but
   * running procurement is not their module, so it leaves their menu.
   */
  { href: '/procurement', labelKey: 'procurement', icon: Truck, permission: 'purchase-orders:manage' },
  { href: '/finance', labelKey: 'finance', icon: Wallet, permission: 'finance:read' },
  { href: '/production', labelKey: 'production', icon: Factory, permission: 'production-orders:read' },
  // `employees:manage`/`payroll:manage` gate EVERY route in this module,
  // including plain GET — there is no read-only view a restricted role
  // could land on, so hide the entry point outright rather than let it
  // 403 immediately.
  { href: '/hr', labelKey: 'hr', icon: Users, permission: 'employees:manage' },
  { href: '/reports', labelKey: 'reports', icon: BarChart3, permission: 'reports:read' },
  // `files:write`, not `files:read`: this is a document EDITOR. Plenty of
  // roles need to open an attachment on a product card without having the
  // company's PDF tooling in their menu.
  { href: '/pdf', labelKey: 'pdf', icon: FileSignature, permission: 'files:write' },
  { href: '/ai', labelKey: 'ai', icon: Sparkles, permission: 'ai:use' },
  { href: '/notifications', labelKey: 'notifications', icon: Bell },
  { href: '/training', labelKey: 'training', icon: GraduationCap },
  { href: '/billing', labelKey: 'billing', icon: CreditCard, permission: 'company:billing' },
  // Any one of these unlocks at least one admin tab (Users / Roles / Audit
  // log) — OR, not AND, unlike every other gate in this app.
  { href: '/admin', labelKey: 'admin', icon: ShieldCheck, permissionAnyOf: ['users:invite', 'users:manage', 'roles:manage', 'audit:read'] },
  { href: '/settings', labelKey: 'settings', icon: Settings },
] as const;

const COLLAPSE_STORAGE_KEY = 'sh-erp-sidebar-collapsed';

/**
 * The LONGEST matching entry wins, not merely a matching one (2026-12-12).
 * Once `/inventory/issue-requests` became its own entry, the plain prefix
 * test lit both it and `/inventory` on the same page — two highlighted
 * items, neither of them wrong on its own terms.
 */
function matchesPath(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * «Заявки в цех» carries a count (2026-12-13 — "коли комірнику буде
 * приходити заявка в цех то в меню буде підсвічуватись кількість заявок
 * поки вона не обробить і не видасть").
 *
 * Everything still owed: new, being gathered, and half-issued alike —
 * the badge clears only once a заявка is fully issued or cancelled. It
 * is deliberately quiet when there is nothing: a permanent "0" trains
 * people to stop looking at the number at all.
 */
function NavBadge({ count, collapsed }: { count: number; collapsed: boolean }) {
  if (count <= 0) return null;

  if (collapsed) {
    // No room for digits next to a centred icon — a dot says "something
    // is waiting", and the tooltip carries the number.
    return <span className="absolute right-2 top-1.5 h-2 w-2 rounded-full bg-primary" aria-hidden="true" />;
  }
  return (
    <span className="ml-auto shrink-0 rounded-full bg-primary px-1.5 py-0.5 text-[11px] font-semibold leading-none text-primary-foreground tabular-nums">
      {count}
    </span>
  );
}

function NavLink({
  href,
  labelKey,
  icon: Icon,
  collapsed,
  badgeCount = 0,
  nested = false,
  hasChildren = false,
  expanded = false,
  onActivate,
}: (typeof NAV_ITEMS)[number] & {
  collapsed: boolean;
  badgeCount?: number;
  nested?: boolean;
  hasChildren?: boolean;
  expanded?: boolean;
  onActivate?: () => void;
}) {
  const t = useTranslations('nav');
  const pathname = usePathname();
  const best = NAV_ITEMS.filter((item) => matchesPath(pathname, item.href)).sort((a, b) => b.href.length - a.href.length)[0];
  const active = best?.href === href;

  const link = (
    <Link
      href={href}
      // Opening the submenu is the SAME click that opens the page — the
      // parent is a real entry, not a folder, so it must never stop
      // being navigable just because something hangs under it.
      onClick={onActivate}
      className={cn(
        'relative flex items-center gap-3 rounded-md border-l-2 py-2 text-sm transition-colors',
        // Indented, smaller icon: a child reads as belonging to the line
        // above it. Collapsed there is no room to indent anything — the
        // icons stand alone, so a child renders exactly like a parent.
        collapsed ? 'justify-center border-l-0 px-0' : nested ? 'pl-7 pr-3' : 'pl-[10px] pr-3',
        active
          ? 'border-primary bg-secondary/70 font-medium text-foreground'
          : 'border-transparent text-muted-foreground hover:bg-secondary/50 hover:text-foreground',
      )}
    >
      <Icon className={cn('shrink-0', nested && !collapsed ? 'h-3.5 w-3.5' : 'h-4 w-4')} />
      {!collapsed && <span className="truncate">{t(labelKey)}</span>}
      <NavBadge count={badgeCount} collapsed={collapsed} />
      {/* Says there is something under this entry before it is opened. */}
      {hasChildren && !collapsed && (
        <ChevronDown
          className={cn('ml-auto h-3.5 w-3.5 shrink-0 transition-transform', expanded ? '' : '-rotate-90')}
          aria-hidden="true"
        />
      )}
    </Link>
  );

  if (!collapsed) return link;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">
        {t(labelKey)}
        {badgeCount > 0 ? ` · ${badgeCount}` : ''}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Flattens the one level of nesting `under` declares: each child is
 * emitted straight after its parent, indented. A child whose parent is
 * NOT in this menu stays where it was declared, at top level — losing the
 * indentation is right, losing the entry would not be.
 *
 * Takes the ALREADY-FILTERED list, so whether a parent is present is a
 * question about this user's menu, not about NAV_ITEMS.
 */
export function orderNavItems<T extends { labelKey: string; under?: string }>(
  visible: readonly T[],
  /**
   * Which parents are open (2026-12-13 — "щоб це підменю зявлялося
   * тільки коли натискаємо на заявка комірнику"). A closed parent still
   * appears, it just carries no children. Omit to keep everything open.
   */
  isExpanded: (parentLabelKey: string) => boolean = () => true,
): Array<{ item: T; nested: boolean; hasChildren: boolean; expanded: boolean }> {
  return visible.flatMap((item) => {
    if (item.under) {
      return visible.some((candidate) => candidate.labelKey === item.under)
        ? []
        : [{ item, nested: false, hasChildren: false, expanded: false }];
    }
    const children = visible.filter((child) => child.under === item.labelKey);
    const expanded = children.length > 0 && isExpanded(item.labelKey);
    return [
      { item, nested: false, hasChildren: children.length > 0, expanded },
      ...(expanded ? children.map((child) => ({ item: child, nested: true, hasChildren: false, expanded: false })) : []),
    ];
  });
}

function SidebarNav({ collapsed }: { collapsed: boolean }) {
  const { data: myPermissions } = useMyPermissions();
  const granted = new Set(myPermissions?.permissionKeys ?? []);
  // While permissions haven't loaded yet, show every item rather than
  // flashing a truncated nav — `visible` only ever removes items once we
  // positively know they're ungranted, never before that's known.
  const visible = NAV_ITEMS.filter((item) => {
    if (!myPermissions) return true;
    // Holding a BROADER right is what disqualifies these: they are
    // somebody else's daily shortcuts, not a capability.
    if ('hideIfAnyOf' in item && item.hideIfAnyOf.some((k) => granted.has(k))) return false;
    if ('permission' in item) return granted.has(item.permission);
    if ('permissionAnyOf' in item) return item.permissionAnyOf.some((k) => granted.has(k));
    return true;
  });
  // Tied to the entry, not to the permission: with the item hidden there
  // is nothing to badge, so polling once a minute would be pure waste.
  const showsIssueRequests = visible.some((item) => 'badge' in item && item.badge === 'open-issue-requests');
  const { data: openIssueRequests } = useOpenMaterialIssueRequestCount(showsIssueRequests);
  const showsIncomingDocuments = visible.some((item) => 'badge' in item && item.badge === 'new-incoming-documents');
  const { data: newIncomingDocuments } = useNewIncomingDocumentCount(showsIncomingDocuments);

  /*
   * The submenu opens on the parent's own click (2026-12-13 — "щоб це
   * підменю зявлялося тільки коли натискаємо на заявка комірнику"), and
   * opens by itself whenever the page you are ON is one of the children
   * — otherwise the entry for the current page would be missing from the
   * menu, which is worse than one extra open row.
   */
  const [openParents, setOpenParents] = useState<string[]>([]);
  const pathname = usePathname();
  const ordered = orderNavItems(visible, (parentLabelKey) =>
    openParents.includes(parentLabelKey) ||
    visible.some((child) => 'under' in child && child.under === parentLabelKey && matchesPath(pathname, child.href)),
  );

  return (
    <nav data-tour="sidebar-nav" className="flex-1 space-y-0.5 overflow-y-auto p-2">
      {ordered.map(({ item, nested, hasChildren, expanded }) => (
        <NavLink
          key={`${item.href}:${item.labelKey}`}
          {...item}
          collapsed={collapsed}
          nested={nested}
          hasChildren={hasChildren}
          expanded={expanded}
          onActivate={
            hasChildren
              ? () =>
                  setOpenParents((prev) =>
                    prev.includes(item.labelKey) ? prev.filter((key) => key !== item.labelKey) : [...prev, item.labelKey],
                  )
              : undefined
          }
          badgeCount={
            'badge' in item && item.badge === 'open-issue-requests'
              ? (openIssueRequests?.count ?? 0)
              : 'badge' in item && item.badge === 'new-incoming-documents'
                ? (newIncomingDocuments?.count ?? 0)
                : 0
          }
        />
      ))}
    </nav>
  );
}

/**
 * Two renderings of the same nav: a persistent, collapsible column on
 * `md:`+ screens, and a slide-in drawer (triggered by Topbar's hamburger
 * button, state shared via MobileNavProvider) below that — this app
 * previously had NO navigation at all under 768px (the sidebar was just
 * `hidden`), a real usability gap on tablet/phone. Collapsed state persists
 * to localStorage (own key, alongside theme-provider's `sh-erp-theme`) —
 * read synchronously isn't needed here (unlike theme) since a collapsed
 * sidebar flashing briefly wide on load is a minor, one-time layout shift,
 * not a jarring color flash.
 */
export function Sidebar() {
  const { open, setOpen } = useMobileNav();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSE_STORAGE_KEY) === '1');
    } catch {
      // Storage can throw in private-browsing/quota-exceeded edge cases — just stays expanded.
    }
  }, []);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(COLLAPSE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Not worth surfacing to the user — collapse state just won't persist.
      }
      return next;
    });
  }

  return (
    <>
      <aside
        className={cn(
          'hidden shrink-0 border-r border-border bg-surface transition-[width] duration-150 md:flex md:flex-col',
          collapsed ? 'w-16' : 'w-60',
        )}
      >
        <div className={cn('flex h-14 items-center gap-2 border-b border-border', collapsed ? 'justify-center px-2' : 'px-4')}>
          <Logo size={24} className="shrink-0" />
          {!collapsed && <span className="truncate text-sm font-semibold">SH ERP</span>}
        </div>
        <SidebarNav collapsed={collapsed} />
        <div className="border-t border-border p-2">
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Розгорнути меню' : 'Згорнути меню'}
            title={collapsed ? 'Розгорнути меню' : 'Згорнути меню'}
            className={cn(
              'flex w-full items-center gap-3 rounded-md py-2 text-sm text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground',
              collapsed ? 'justify-center' : 'px-3',
            )}
          >
            {collapsed ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
            {!collapsed && <span>Згорнути</span>}
          </button>
        </div>
      </aside>

      {open && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-background/80 backdrop-blur-sm" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-64 flex-col border-r border-border bg-surface shadow-lg">
            <div className="flex h-14 items-center justify-between gap-2 border-b border-border px-4">
              <div className="flex items-center gap-2">
                <Logo size={24} />
                <span className="text-sm font-semibold">SH ERP</span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close menu"
                className="rounded-md p-1 text-muted-foreground hover:bg-secondary"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <SidebarNav collapsed={false} />
          </aside>
        </div>
      )}
    </>
  );
}
