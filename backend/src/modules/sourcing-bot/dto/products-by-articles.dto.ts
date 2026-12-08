import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsString, MaxLength } from 'class-validator';

/** "при натисканні на деталь щоб... показувало що саме це за деталь" (2026-12-08) — the 3D explorer reads part names out of the GLB in the browser and asks here which catalogue products they are. */
export class ProductsByArticlesDto {
  @ApiProperty({ type: [String], description: 'Артикули, вичитані з назв вузлів 3D-моделі.' })
  @IsArray()
  // Matches MODEL_PART_LOOKUP_CAP in the service; rejected here rather than
  // silently truncated, so a caller sending more learns that it did.
  @ArrayMaxSize(300)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  articles!: string[];
}
