import { ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateStockGroupDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;
}

export class AssignStockGroupDto {
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true })
  productIds!: string[];

  /** Omitted or null drops the products into «Без групи». */
  @IsOptional()
  @IsUUID()
  stockGroupId?: string | null;
}

export class StockCostPdfDto {
  @IsOptional()
  @IsIn(['group', 'supplier'])
  groupBy?: 'group' | 'supplier';

  /** Empty or omitted means every group. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  groupKeys?: string[];

  /** Empty or omitted means every product in the chosen groups. */
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  productIds?: string[];
}
