import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { FileDomain } from '@prisma/client';

/*
 * Every domain the schema has, not a hand-kept copy of it (2026-12-13 —
 * "коли адміністратор хоче надіслати файл комірнику видає помилку і
 * пише файл не прикріплено").
 *
 * The list used to be typed out here and had drifted six values behind
 * the Prisma enum: INCOMING_DOCUMENT, QUOTATION_DOCUMENT,
 * PRODUCTION_EXECUTION_PHOTO, PURCHASE_REQUEST_DOCUMENT,
 * PURCHASE_ORDER_DOCUMENT and SOURCING_OUTREACH_LETTER all failed
 * validation with a 400 — the row was created, the upload was refused,
 * and the screen honestly reported «файл не прикріплено». Deriving it
 * means a new domain can never be half-added again.
 */
const FILE_DOMAINS = Object.values(FileDomain);

export class CreatePresignedUploadDto {
  @ApiProperty({ enum: FILE_DOMAINS })
  @IsIn(FILE_DOMAINS)
  domain!: FileDomain;

  @ApiProperty({ example: 'Product', description: 'The entity type this file attaches to, e.g. "Product", "Assembly".' })
  @IsString()
  @MaxLength(64)
  entityType!: string;

  @ApiProperty()
  @IsUUID()
  entityId!: string;

  @ApiProperty({ example: 'front-view.jpg' })
  @IsString()
  @MaxLength(255)
  originalName!: string;

  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  @MaxLength(127)
  mimeType!: string;

  @ApiProperty({ example: 245_760, description: 'Bytes. Enforced again at confirm time against R2 HeadObject.' })
  @IsInt()
  @Min(1)
  @Max(200 * 1024 * 1024) // 200MB ceiling (2026-10-09, raised from 100MB — a real assembly .glb came in at ~105MB) — still well under R2's own limits
  sizeBytes!: number;

  @ApiProperty({ required: false, default: false, description: 'true for branding assets that must be visible pre-login.' })
  @IsOptional()
  @IsBoolean()
  isPublic?: boolean;
}
