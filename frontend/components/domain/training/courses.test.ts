import uk from '@/messages/uk.json';
import en from '@/messages/en.json';
import pl from '@/messages/pl.json';
import de from '@/messages/de.json';
import { COURSE_BLUEPRINTS, buildCourses } from './courses';

/** The real Storekeeper role on production — 11 keys, no more. */
const STOREKEEPER = new Set([
  'files:read',
  'inventory-sessions:manage',
  'products:read',
  'purchase-orders:read',
  'purchase-orders:receive',
  'shipments:read',
  'stock:adjust',
  'stock:read',
  'suppliers:read',
  'units:manage',
  'warehouses:manage',
]);

const LOCALES = { uk, en, pl, de } as Record<string, { trainingCourses: Record<string, Record<string, Record<string, string>>> }>;

function lookup(locale: string) {
  const ns = LOCALES[locale].trainingCourses;
  return (key: string) => {
    const [kind, ident, field] = key.split('.');
    const value = ns[kind]?.[ident]?.[field];
    if (!value) throw new Error(`${locale}: missing trainingCourses.${key}`);
    return value;
  };
}

describe('training courses', () => {
  /**
   * The copy moved out of courses.ts into messages (2026-12-13 —
   * "переклади все на 4 мови"). A missing key renders as the raw key
   * inside a lesson, so every blueprint must resolve in every language.
   */
  it.each(Object.keys(LOCALES))('has complete copy in %s', (locale) => {
    const courses = buildCourses(lookup(locale), () => true);

    expect(courses).toHaveLength(COURSE_BLUEPRINTS.length);
    for (const course of courses) {
      expect(course.title).toBeTruthy();
      expect(course.description).toBeTruthy();
      for (const step of course.steps) {
        expect(step.title).toBeTruthy();
        expect(step.what).toBeTruthy();
        expect(step.why).toBeTruthy();
        if (step.mode === 'practice') expect(step.instruction).toBeTruthy();
      }
    }
  });

  /**
   * The point of the whole change: before it, the storekeeper opened
   * Навчання and found 27 courses about the catalogue, specifications,
   * orders, production and finance — none of which are in her menu.
   */
  describe('what the storekeeper sees', () => {
    const courses = buildCourses(lookup('uk'), (permission) => STOREKEEPER.has(permission));
    const ids = courses.map((c) => c.id);

    it('includes every warehouse course', () => {
      for (const id of [
        'wh-desk',
        'wh-issue-requests',
        'wh-incoming-documents',
        'wh-invoice-import',
        'wh-manual-receive',
        'wh-stock',
        'wh-stock-take',
        'wh-labels',
        'wh-deliveries',
      ]) {
        expect(ids).toContain(id);
      }
    });

    it('drops the courses whose screens are not in her menu', () => {
      for (const id of ['bom', 'sales-order', 'production-orders', 'finance', 'hr', 'procurement', 'full-cycle', 'cutting']) {
        expect(ids).not.toContain(id);
      }
    });

    /**
     * Found by reading her list end to end (2026-12-13): four office
     * courses still reached her. «04 — Склад» and «13 — Приймання» say
     * the same things as her own «Склад 06» and «Склад 09», and «15 —
     * Відвантаження» teaches creating a shipment, which needs
     * `shipments:manage` she does not hold.
     */
    it('does not duplicate her own track with the office version of it', () => {
      for (const id of ['warehouse', 'receiving', 'shipments']) {
        expect(ids).not.toContain(id);
      }
    });

    it('leaves her exactly the warehouse track plus the basics', () => {
      expect(ids).toEqual([
        'basics',
        'wh-desk',
        'wh-issue-requests',
        'wh-incoming-documents',
        'wh-invoice-import',
        'wh-manual-receive',
        'wh-stock',
        'wh-stock-take',
        'wh-labels',
        'wh-deliveries',
      ]);
    });

    it('keeps the ungated basics', () => {
      expect(ids).toContain('basics');
    });
  });

  it('gives an administrator everything, warehouse courses included', () => {
    const everything = buildCourses(lookup('uk'), () => true).map((c) => c.id);
    expect(everything).toContain('full-cycle');
    expect(everything).toContain('wh-issue-requests');
  });

  /**
   * A lesson that names a button the app does not have is worse than no
   * lesson. Reviewing the warehouse track by hand (2026-12-13) turned up
   * ten such slips at once — «Оприбуткувати» where the button says
   * «Оприходувати на склад», «Додати рядок» where it says «Додати
   * позицію», four cards on a dashboard that now has three. Every label
   * a warehouse step quotes in «…» must exist verbatim in that same
   * language's own UI strings.
   */
  describe.each(Object.keys(LOCALES))('quoted UI labels in %s', (locale) => {
    const messages = LOCALES[locale] as unknown as Record<string, Record<string, unknown>>;
    const uiStrings = new Set<string>();
    for (const [namespace, entries] of Object.entries(messages)) {
      if (namespace === 'trainingCourses' || typeof entries !== 'object') continue;
      for (const value of Object.values(entries)) {
        if (typeof value === 'string') uiStrings.add(value);
      }
    }

    // Free-standing quotes that are narration, not a control's name.
    const NARRATION = new Set([
      'тут щось чекає',
      'тут усе зроблено',
      'куди поділося',
      'something is waiting here',
      'everything here is done',
      'where did it go',
      'tu coś czeka',
      'tu wszystko zrobione',
      'gdzie się podziało',
      'hier wartet etwas',
      'hier ist alles erledigt',
      'wo ist es hin',
    ]);

    const steps = (messages.trainingCourses as unknown as { step: Record<string, Record<string, string>> }).step;

    it('names only controls that exist', () => {
      const unknown: string[] = [];
      for (const [id, fields] of Object.entries(steps)) {
        if (!id.startsWith('wh-')) continue;
        for (const text of Object.values(fields)) {
          for (const [, quoted] of text.matchAll(/«([^»]+)»/g)) {
            if (NARRATION.has(quoted.toLowerCase())) continue;
            // A label may be rendered with a count suffix, e.g. «Оприбуткувати (3)».
            const exists = [...uiStrings].some((s) => s === quoted || s.startsWith(`${quoted} (`));
            if (!exists) unknown.push(`${id}: «${quoted}»`);
          }
        }
      }
      expect(unknown).toEqual([]);
    });
  });

  /** A course with no steps would start and immediately end. */
  it('never ships an empty course', () => {
    for (const blueprint of COURSE_BLUEPRINTS) {
      expect(blueprint.steps.length).toBeGreaterThan(0);
    }
  });
});
