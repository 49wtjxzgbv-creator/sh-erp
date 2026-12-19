import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const REPORT_LANGUAGES = ['uk', 'de'] as const;

export class CreateInvoiceReportDto {
  @IsString()
  @MaxLength(200)
  name!: string;

  /** In the sequence they should print in — the report's own order, not the orders'. */
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  orderIds!: string[];

  @IsOptional()
  @IsIn(REPORT_LANGUAGES)
  language?: 'uk' | 'de';
}

export class UpdateInvoiceReportLineDto {
  @IsUUID()
  id!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  invoiceNumber?: string;

  /** Typing a figure in is what resolves an unreadable scan — the service clears the flag. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;

  @IsOptional()
  @IsISO8601()
  documentDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;

  /** Kept in the report, left off the sheet — a document that turned out not to be an invoice. */
  @IsOptional()
  @IsBoolean()
  excluded?: boolean;

  @IsOptional()
  @IsBoolean()
  delete?: boolean;
}

export class NewInvoiceReportLineDto {
  @IsUUID()
  customerOrderId!: string;

  @IsString()
  @MaxLength(64)
  invoiceNumber!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;

  @IsOptional()
  @IsISO8601()
  documentDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

export class UpdateInvoiceReportDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsIn(REPORT_LANGUAGES)
  language?: 'uk' | 'de';

  /** Resending the whole list is how the sheet is re-sequenced; an order dropped from it takes its lines with it. */
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  orderIds?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateInvoiceReportLineDto)
  lines?: UpdateInvoiceReportLineDto[];

  /** An invoice that exists on no attachment at all — 224727 and its two siblings were exactly this. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => NewInvoiceReportLineDto)
  newLines?: NewInvoiceReportLineDto[];
}
