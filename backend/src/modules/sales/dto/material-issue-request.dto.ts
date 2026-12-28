import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min, ValidateNested } from 'class-validator';

export class CreateMaterialIssueRequestDto {
  @ApiPropertyOptional({ description: 'Вільний коментар комірнику — наприклад, куди нести або на коли.' })
  @IsOptional()
  @IsString()
  comment?: string;

  /**
   * Вибрані позиції (2026-12-13 — "щоб ми могли обирати що саме нам
   * поки треба з цього замовлення"). Omit for the whole sheet. What is
   * left out stays outstanding and comes back in the next заявка for
   * this order — nothing is lost by sending part of it today.
   */
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  productIds?: string[];
}

export class SavePickedLineDto {
  @ApiProperty({ description: 'Рядок заявки.' })
  @IsUUID()
  lineId!: string;

  @ApiProperty({ description: 'Скільки комірник зібрав і планує видати. Складу не чіпає.' })
  @IsNumber()
  @Min(0)
  pickedQty!: number;

  @ApiPropertyOptional({ description: 'Виправлена потреба — коли видно, що в заявці попросили не стільки.' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  requiredQty?: number;

  @ApiPropertyOptional({ description: 'Примітка до рядка — наприклад, чому видано менше.' })
  @IsOptional()
  @IsString()
  note?: string;
}

export class SavePickedDto {
  @ApiProperty({ type: [SavePickedLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SavePickedLineDto)
  lines!: SavePickedLineDto[];
}

export class IssueMaterialLineDto {
  @ApiProperty({ description: 'Рядок заявки.' })
  @IsUUID()
  lineId!: string;

  /**
   * Deliberately NOT capped at the line's requiredQty: a fitter who needs
   * three more bolts than the BOM claims should not need a second
   * document, and the stock ledger records what physically left either
   * way. Zero is allowed and simply skipped, so the UI can submit every
   * line and let the server sort out which ones moved.
   */
  @ApiProperty({ description: 'Скільки видано зараз. 0 — рядок пропускається.' })
  @IsNumber()
  @Min(0)
  qty!: number;
}

export class IssueMaterialDto {
  @ApiPropertyOptional({ description: 'Склад, з якого видають. За замовчуванням — основний.' })
  @IsOptional()
  @IsUUID()
  warehouseId?: string;

  /**
   * Omit to confirm exactly what was gathered (`pickedQty` on every line)
   * — the normal path, and the one the Підтвердити видачу button uses.
   * Pass explicit lines only to hand over something other than what was
   * saved.
   */
  @ApiPropertyOptional({ type: [IssueMaterialLineDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => IssueMaterialLineDto)
  lines?: IssueMaterialLineDto[];
}

/**
 * A line somebody adds by hand while the заявка is still a draft
 * (2026-12-13). The requirements pool produces the lines this document
 * starts with; this is for what it could not know — consumables, a
 * replacement the shop asked for, anything outside the BOM.
 */
export class AddIssueLineDto {
  @ApiProperty()
  @IsUUID()
  productId!: string;

  @ApiProperty({ description: 'Скільки потрібно видати. Завжди додатна.' })
  @IsNumber()
  @Min(0.001)
  requiredQty!: number;

  @ApiPropertyOptional({ description: 'Примітка до рядка — наприклад, навіщо це додали.' })
  @IsOptional()
  @IsString()
  note?: string;
}

/**
 * Заявка, яку збирають вручну, без замовлення (2026-12-13). Lines are
 * whatever was picked; `AddIssueLineDto` already describes one of them.
 */
export class CreateAdHocIssueRequestDto {
  @ApiPropertyOptional({ description: 'Вільний коментар комірнику — наприклад, куди нести або на коли.' })
  @IsOptional()
  @IsString()
  comment?: string;

  @ApiProperty({ type: [AddIssueLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AddIssueLineDto)
  lines!: AddIssueLineDto[];
}

/**
 * Closing a заявка that will not be issued in full (2026-12-28 — "якщо
 * більше нічого не планується видаватись ... фактично видачі більше не
 * буде").
 */
export class CloseIssueRequestDto {
  /** Optional note — «немає на складі», «цех забрав менше». */
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
