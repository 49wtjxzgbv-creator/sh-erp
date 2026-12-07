import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

/** "вший себе у вебзастосунок" (2026-12-07) — one free-text question for the in-app assistant. Capped because every question becomes a paid API call plus up to MAX_TOOL_ROUNDS tool round-trips. */
export class AskAssistantDto {
  @ApiProperty({ description: 'Питання користувача, звичайним текстом.' })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  question!: string;
}
