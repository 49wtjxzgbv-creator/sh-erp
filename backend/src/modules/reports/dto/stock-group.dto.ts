import { ArrayMinSize, IsArray, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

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
