import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { UpdateCompanyAiSettingsDto } from './company-ai-settings.dto';
import { AI_PROVIDER_NAMES } from '../ai-provider-names';

/**
 * The gap this closes (2026-12-15): Claude was wired through the adapter,
 * the service and the Settings → AI dropdown on 2026-12-14, but this DTO
 * kept a hand-written `@IsIn(['gemini', 'deepseek'])`. Picking Claude in
 * the UI answered "provider must be one of the following values: gemini,
 * deepseek" — a dead option nobody noticed until a real user tried to
 * save it. Driving the test off `AI_PROVIDER_NAMES` means a fourth vendor
 * is covered the moment it joins the list.
 */
describe('UpdateCompanyAiSettingsDto', () => {
  const errorsFor = (payload: Record<string, unknown>) => validate(plainToInstance(UpdateCompanyAiSettingsDto, payload));

  it.each(AI_PROVIDER_NAMES)('accepts every vendor the app offers — %s', async (provider) => {
    expect(await errorsFor({ provider })).toHaveLength(0);
  });

  it('rejects a vendor that does not exist', async () => {
    const errors = await errorsFor({ provider: 'openai' });
    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe('provider');
  });

  it('accepts an omitted provider — the field is optional', async () => {
    expect(await errorsFor({ apiKey: 'sk-test' })).toHaveLength(0);
  });

  it('accepts an empty apiKey — that is how a key is cleared', async () => {
    expect(await errorsFor({ apiKey: '' })).toHaveLength(0);
  });

  it('accepts provider and apiKey together — the Settings form saves both at once', async () => {
    expect(await errorsFor({ provider: 'claude', apiKey: 'sk-ant-test' })).toHaveLength(0);
  });
});
