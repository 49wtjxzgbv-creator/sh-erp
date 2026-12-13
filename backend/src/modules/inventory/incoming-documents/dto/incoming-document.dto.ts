import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

const KINDS = ['DELIVERY_NOTE', 'INVOICE', 'OTHER'] as const;

/**
 * Надіслати комірнику накладну чи інвойс (2026-12-13).
 *
 * The row is created BEFORE the file is uploaded: the upload needs an
 * entity to attach to, and FileAsset is keyed by (entityType, entityId).
 * So the client creates the envelope, then uploads into it — the same
 * order every other document field in this app uses.
 */
export class SendIncomingDocumentDto {
  @ApiProperty({ description: 'Номер накладної або просто "від Метизбуду, 13.12" — те, за чим комірник її впізнає.' })
  @IsString()
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ enum: KINDS })
  @IsOptional()
  @IsEnum(KINDS as unknown as object)
  kind?: (typeof KINDS)[number];

  @ApiPropertyOptional({ description: 'Постачальник, якщо відомий.' })
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @ApiPropertyOptional({ description: 'Коментар комірнику — наприклад, "прийшло без пакувального листа".' })
  @IsOptional()
  @IsString()
  note?: string;
}

export class UpdateIncomingDocumentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ enum: KINDS })
  @IsOptional()
  @IsEnum(KINDS as unknown as object)
  kind?: (typeof KINDS)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  supplierId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}
