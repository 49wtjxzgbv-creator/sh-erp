import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsUUID } from 'class-validator';

/**
 * What goes on the printed stock-cost sheet the Mini App asks for
 * (2026-12-27 — "зроби можливість друкувати пдф оцінку складу в додатку
 * телеграм").
 *
 * Both fields optional: with neither, the sheet is the whole warehouse
 * grouped by stock group — which is what the button does on first tap.
 */
export class StockCostPdfDto {
  @ApiPropertyOptional({ enum: ['group', 'supplier'], default: 'group' })
  @IsOptional()
  @IsIn(['group', 'supplier'])
  groupBy?: 'group' | 'supplier';

  /**
   * Products to include; omitted or empty means every product in stock.
   * Capped well above the real catalogue (251 products carry stock
   * today) so a malformed client cannot push an unbounded `IN` list.
   */
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5000)
  @IsUUID('4', { each: true })
  productIds?: string[];
}
