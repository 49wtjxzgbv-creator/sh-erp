import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';

/**
 * One earlier turn of the same conversation (2026-12-14 — "хотілося б з
 * ним говорити як з джпт"). Until now the endpoint took a single question
 * and nothing else: the Mini App rendered a chat, but the model saw every
 * message as the first one it had ever read, so "а скільки з них 4191?"
 * was unanswerable by construction.
 */
export class AssistantTurnDto {
  @ApiProperty({ enum: ['user', 'assistant'], description: 'Хто це сказав.' })
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @ApiProperty({ description: 'Текст репліки.' })
  @IsString()
  @MaxLength(4000)
  text!: string;
}

/** "вший себе у вебзастосунок" (2026-12-07) — one free-text question for the in-app assistant. Capped because every question becomes a paid API call plus up to MAX_TOOL_ROUNDS tool round-trips. */
export class AskAssistantDto {
  @ApiProperty({ description: 'Питання користувача, звичайним текстом.' })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  question!: string;

  /**
   * Preceding turns, oldest first, WITHOUT the current question. Bounded
   * at 20 for the same reason `question` is capped: every turn is resent
   * on every request and is paid for again. The client sends its own tail
   * rather than the server storing a session — nothing here is worth
   * persisting, and a stored thread would be one more thing to scope to a
   * tenant and expire.
   */
  @ApiPropertyOptional({ type: [AssistantTurnDto], description: 'Попередні репліки цієї ж розмови, від найстаршої.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AssistantTurnDto)
  history?: AssistantTurnDto[];
}
