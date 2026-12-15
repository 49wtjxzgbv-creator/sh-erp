'use client';

import {
  Bolt,
  Ruler,
  Zap,
  Cog,
  Disc,
  Wrench,
  Scissors,
  Blocks,
  Waves,
  LayoutGrid,
  ClipboardList,
  Package,
  Factory,
  Search,
  MessageCircle,
  BarChart3,
  Boxes,
  Weight,
  Warehouse,
  type LucideIcon,
} from 'lucide-react';

/**
 * One icon vocabulary for the whole Mini App (2026-12-08 — "преміальним та
 * у стилі епл").
 *
 * This replaces emoji (📂 🔎 🏭 📊 🔩 📏 ⚙️ 🛞 …). Emoji were the fastest way
 * to ship the first version and they carried meaning fine, but they are the
 * single loudest "this is a web page" signal in the UI: each one is a
 * full-colour bitmap from a different design language, at a different
 * optical weight, and none of them match the text they sit next to. A
 * stroked line icon inherits `currentColor` and the surrounding weight, so
 * it reads as typography.
 *
 * `lucide-react` is already a dependency (components/ui uses it), so this
 * costs no new bundle weight beyond the glyphs actually imported — and
 * nothing is hand-drawn, so nothing drifts off-grid.
 *
 * Deliberately NOT replaced: the 🇩🇪/🇺🇦 flags on price chips. Those encode
 * which country's price a figure is, which is information, not decoration —
 * a line icon cannot say "German price" at 13px.
 */

/** Stroke weight used everywhere in this app. 1.75 sits between Lucide's default 2 (too heavy next to SF Pro) and 1.5 (too faint on a phone). */
export const ICON_STROKE = 1.75;

/**
 * Sourcing-category code → icon, replacing CATEGORY_ICONS' emoji one for
 * one. Codes come from the backend's own seeded categories (see
 * expand-sourcing-catalog.ts); `ALL` is the synthetic "всі товари" entry.
 */
export const CATEGORY_ICON: Record<string, LucideIcon> = {
  ALL: LayoutGrid,
  A: Bolt, // Метизи
  B: Ruler, // Різка труби в розмір
  V: Zap, // Лазерна різка + гнуття
  G_A: Cog, // Мотор-редуктори
  G_B: Disc, // Підшипники
  G_V: Cog, // Ролики та шестерні
  G_G: Wrench, // Т-гайки
  D: Scissors, // Токарні деталі
  E: Blocks, // Зварні рамні конструкції
  J: Waves, // Стрічки, щітки, ущільнювачі
};

export function categoryIcon(code: string): LucideIcon {
  return CATEGORY_ICON[code] ?? Package;
}

export {
  Package as ProductIcon,
  Factory as SupplierIcon,
  Search as SearchIcon,
  MessageCircle as AssistantIcon,
  BarChart3 as StatusIcon,
  Boxes as AssemblyIcon,
  Weight as WeightIcon,
  /** Stock on hand (2026-12-11) — a warehouse, not a box: `Package as ProductIcon` already stands for the item itself, and the two must not read as the same thing. */
  Warehouse as StockIcon,
  LayoutGrid as CategoriesIcon,
  /** Customer orders (2026-12-15) — a clipboard, matching the ERP sidebar's own «План виробництва» icon, so the same thing is not two different pictures across the two apps. */
  ClipboardList as OrdersIcon,
};
