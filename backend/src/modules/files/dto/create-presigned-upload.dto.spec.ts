import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { FileDomain } from '@prisma/client';
import { CreatePresignedUploadDto } from './create-presigned-upload.dto';

const valid = {
  entityType: 'IncomingDocument',
  entityId: '9f8e7d6c-1234-4abc-9def-0123456789ab',
  originalName: 'vn-1024.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 1024,
};

/**
 * The whitelist used to be hand-typed and drifted six values behind the
 * schema (2026-12-13): uploading an incoming document, a quotation, a
 * production photo, a purchase request/order document or a sourcing
 * letter all 400'd, which the UI reported as «файл не прикріплено».
 */
describe('CreatePresignedUploadDto', () => {
  it.each(Object.values(FileDomain))('accepts %s — every domain the schema has', async (domain) => {
    const errors = await validate(plainToInstance(CreatePresignedUploadDto, { ...valid, domain }));
    expect(errors).toEqual([]);
  });

  it('still refuses a domain that is not in the schema', async () => {
    const errors = await validate(plainToInstance(CreatePresignedUploadDto, { ...valid, domain: 'NOT_A_DOMAIN' }));
    expect(errors.map((e) => e.property)).toContain('domain');
  });
});
