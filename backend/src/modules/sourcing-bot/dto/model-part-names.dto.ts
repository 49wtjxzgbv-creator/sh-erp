import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsString, MaxLength } from 'class-validator';

/**
 * "при натисканні на деталь щоб... показувало що саме це за деталь"
 * (2026-12-08) — the 3D explorer reads part names out of the GLB in the
 * browser and asks the backend which catalogue products they are.
 *
 * Raw CAD names, NOT pre-extracted article numbers: matching is done by
 * `matchProductByName`, the same function the main ERP's STEP import uses,
 * and it needs the whole name to work (a standard fastener carries no
 * article at all, only its standard and size).
 */
export class ModelPartNamesDto {
  @ApiProperty({ type: [String], description: 'Назви вузлів 3D-моделі, як їх записав CAD.' })
  @IsArray()
  // Matches MODEL_PART_LOOKUP_CAP in the service; rejected here rather than
  // silently truncated, so a caller sending more learns that it did.
  @ArrayMaxSize(300)
  @IsString({ each: true })
  @MaxLength(300, { each: true })
  names!: string[];
}
