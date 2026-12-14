import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Currency } from '@prisma/client';

// Preserves every column from the old Products sheet (Phase 1 data
// dictionary) verbatim — see schema.prisma's Product model for the field
// list this DTO mirrors 1:1.
export class CreateProductDto {
  @ApiProperty({ example: 'ABC-1001', description: 'Unique business key, case-insensitive within the company (citext).' })
  @IsString()
  @MinLength(1)
  article!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  code?: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  /**
   * "може в картці товару зробити можливість вносити слова як називаємо і
   * для чого та чи інша деталь" (2026-12-14). The shop floor says "короб"
   * for what the catalogue calls "U-Blech" — seven real products, with
   * stock, that neither search nor the Telegram assistant could find by
   * the word everybody actually uses. Free text, comma-separated by
   * convention only.
   */
  @ApiPropertyOptional({ description: 'Цехові назви цього товару, через кому. Враховуються пошуком і помічником.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  aliases?: string;

  @ApiPropertyOptional({ description: 'Для чого ця деталь — словами команди. Використовує помічник, у списках не показується.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  purpose?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  productGroup?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  family?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  type?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  kind?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  productLine?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  barcode?: string;

  @ApiProperty({ description: 'Must reference an existing CompanyUnit for this company (decision 1).' })
  @IsUUID()
  unitId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  unitsPerPackage?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cell?: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minQty?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  localPriceExclVat?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  localPriceInclVat?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  germanPriceExclVat?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  germanPriceInclVat?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  sellPriceEur?: number;

  @ApiPropertyOptional({
    enum: Currency,
    default: 'EUR',
    description:
      'Multi-currency module (2026-10-29) — covers localPrice*/sellPriceEur only. Does NOT cover germanPrice*, which is always a EUR-denominated German-market benchmark regardless of this.',
  })
  @IsOptional()
  @IsEnum(Currency)
  currency?: Currency;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  weightPerUnitKg?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  warrantyMonths?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  status?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  manufacturer?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  manufacturerCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  countryOfOrigin?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  priceListRef?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;

  @ApiPropertyOptional({ description: 'Must belong to the same company (composite FK, decision 4).' })
  @IsOptional()
  @IsUUID()
  defaultSupplierId?: string;
}

export class UpdateProductDto extends PartialType(CreateProductDto) {}
