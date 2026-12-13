/**
 * Course/step STRUCTURE lives in courses.ts; the teaching copy lives in
 * `messages/*.json` under `trainingCourses`, keyed by step/course id
 * (2026-12-13 — "переклади все на 4 мови"). It used to be Ukrainian-only
 * string literals in courses.ts, which meant a Polish or German user got
 * a Ukrainian lesson inside an otherwise translated app.
 */

export type TrainingStepMode = 'demo' | 'practice';

export interface TrainingStepCheckpoint {
  /** Step is considered done once the app navigates to a route starting with this prefix — a real signal, since every create-form in this app only navigates on a successful API call. */
  type: 'route';
  route: string;
}

export interface TrainingStep {
  id: string;
  title: string;
  /** "Що ми зараз робимо." */
  what: string;
  /** "Навіщо це потрібно." */
  why: string;
  /** Real app route this step lives on. */
  route: string;
  /** Matches a `data-tour="…"` attribute on the real element to spotlight. Omit for a step with no single element to point at (e.g. an overview step). */
  targetSelector?: string;
  mode: TrainingStepMode;
  /** Practice-only: the literal instruction shown, e.g. "Введіть назву «[Навчання] Тестовий виріб» і натисніть Зберегти." */
  instruction?: string;
  /** Practice-only: how completion is detected. Absent = user confirms manually via "Готово, далі". Deliberately coarse — no per-field validation, per product decision. */
  checkpoint?: TrainingStepCheckpoint;
  /**
   * Practice-only: marks that this step, once its checkpoint fires, created
   * a real entity worth tracking for cleanup — see training-sandbox.ts.
   * Limited to types that actually have a real undo action in the backend
   * today (`DELETE products/:id`, `POST customer-orders/:id/cancel`) — e.g.
   * PurchaseOrder has neither a delete nor a cancel endpoint, so a practice
   * step that creates one is real, useful practice, but is deliberately NOT
   * tagged here: claiming "Очистити навчальні дані" removes it would be
   * lying about what the backend can actually do.
   */
  sandboxEntity?: 'product' | 'assembly' | 'customerOrder';
}

export interface TrainingCourse {
  id: string;
  title: string;
  description: string;
  steps: TrainingStep[];
}

/** A course before its copy is attached — structure plus the right it needs. */
export interface CourseBlueprint {
  id: string;
  /**
   * The permission whose absence makes this course pointless: its screens
   * are not in that person's menu. `null` = everyone (the basics).
   */
  requires: string | null;
  steps: StepBlueprint[];
}

/** A step before its copy is attached. */
export type StepBlueprint = Omit<TrainingStep, 'title' | 'what' | 'why' | 'instruction'>;
