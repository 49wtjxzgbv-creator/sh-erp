/**
 * Ukrainian plurals, for the counts these screens print.
 *
 * Written out rather than abbreviated (2026-12-16 — "там скорочення типу
 * 3 поз 5 поз там є ж місце щоб не скорочувати це слово"). Doing that
 * needs the real grammar, because the word changes shape with the number:
 * 1 позиція, 2 позиції, 5 позицій — and 11 to 14 take the «позицій» form
 * no matter what their last digit says, which is the case a naive
 * `n === 1 ? … : …` always gets wrong.
 */
export function plural(n: number, one: string, few: string, many: string): string {
  const lastTwo = Math.abs(n) % 100;
  const last = Math.abs(n) % 10;
  // 11–14 are the exception: «одинадцять позицій», never «позиція».
  if (lastTwo >= 11 && lastTwo <= 14) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

/** «1 позиція» / «3 позиції» / «12 позицій». */
export function positions(n: number): string {
  return `${n} ${plural(n, 'позиція', 'позиції', 'позицій')}`;
}
