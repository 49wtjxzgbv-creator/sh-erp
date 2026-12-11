/** "до кожного товару ще додати вагу" (2026-11-11) — up to 2 decimals, trailing zeros trimmed (0.5 кг, not 0.50 кг). */
export function formatWeightKg(weightKg: number): string {
  return `${Number(weightKg.toFixed(2))} кг`;
}

/** A stock or BOM quantity: up to 2 decimals, trailing zeros trimmed (6, not 6.000) — the same convention as formatWeightKg, and it matters because warehouse quantities are Decimal(14,3) and a count of bolts should not read as "26.000". */
export function formatQty(qty: number): string {
  return `${Number(qty.toFixed(2))}`;
}
