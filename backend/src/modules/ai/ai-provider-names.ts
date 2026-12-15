/**
 * The one list of AI vendors this ERP can talk to.
 *
 * Its own file, not a const inside `AiSettingsService`, because
 * `UpdateCompanyAiSettingsDto` has to validate against it and that service
 * already imports the DTO — importing back the other way would close a
 * cycle.
 *
 * Why it exists at all (2026-12-15): Claude was added as a third vendor on
 * 2026-12-14 to `AiProviderName`, to `AiService`'s adapter switch and to
 * the Settings → AI dropdown, but the DTO kept its own hand-written
 * `@IsIn(['gemini', 'deepseek'])`. The dropdown offered Claude and the
 * backend answered "provider must be one of the following values: gemini,
 * deepseek" — a dead option in the UI, found only when a real user tried
 * to save it. A second copy of a list is a second place to forget.
 */
export const AI_PROVIDER_NAMES = ['gemini', 'deepseek', 'claude'] as const;

export type AiProviderName = (typeof AI_PROVIDER_NAMES)[number];
