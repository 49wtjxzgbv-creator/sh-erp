import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { AskAssistantDto, MAX_ATTACHMENT_BASE64 } from './ask-assistant.dto';

/**
 * The attachment rules are enforced here rather than at the provider
 * (2026-12-15). A .heic — what an iPhone shoots by default — would
 * otherwise sail through to Anthropic and come back as an opaque
 * rejection, instead of a sentence telling someone which camera setting
 * to change.
 */
describe('AskAssistantDto attachments', () => {
  const dto = (payload: Record<string, unknown>) => validate(plainToInstance(AskAssistantDto, payload));
  const base = { question: 'Що це за деталь?' };

  it.each(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'])('accepts %s', async (mimeType) => {
    expect(await dto({ ...base, attachments: [{ mimeType, data: 'QUJD' }] })).toHaveLength(0);
  });

  it('rejects a type no provider will take', async () => {
    const errors = await dto({ ...base, attachments: [{ mimeType: 'image/heic', data: 'QUJD' }] });
    expect(errors).toHaveLength(1);
  });

  it('rejects content that is not base64 — a data: URL is the usual slip', async () => {
    const errors = await dto({ ...base, attachments: [{ mimeType: 'image/png', data: 'data:image/png;base64,QUJD' }] });
    expect(errors).toHaveLength(1);
  });

  it('rejects a file past the size ceiling', async () => {
    const errors = await dto({ ...base, attachments: [{ mimeType: 'image/png', data: 'A'.repeat(MAX_ATTACHMENT_BASE64 + 1) }] });
    expect(errors).toHaveLength(1);
  });

  it('accepts a question with no attachments at all', async () => {
    expect(await dto(base)).toHaveLength(0);
  });

  /* Three is already more than anyone photographs at once, and each one is paid for. */
  it('refuses more than three files', async () => {
    const one = { mimeType: 'image/png', data: 'QUJD' };
    expect(await dto({ ...base, attachments: [one, one, one] })).toHaveLength(0);
    expect(await dto({ ...base, attachments: [one, one, one, one] })).toHaveLength(1);
  });

  /* A bare image leaves the model guessing whether it was asked to identify the part, read the drawing, or check stock. */
  it('still requires a question when a file is attached', async () => {
    const errors = await dto({ question: '', attachments: [{ mimeType: 'image/png', data: 'QUJD' }] });
    expect(errors.some((e) => e.property === 'question')).toBe(true);
  });
});
