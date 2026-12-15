import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';

/** ~5 MB of base64 ≈ 3.7 MB of file — declared ahead of the DTOs because a decorator argument is evaluated at class-definition time. */
export const MAX_ATTACHMENT_BASE64 = 5_000_000;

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


/**
 * A photo or PDF sent along with the question (2026-12-15 — "фото пдф
 * креслення і тд він не вміє").
 *
 * Inline base64 rather than an upload-then-reference flow: the file is
 * read once, by one model, and then has no further life. Storing it would
 * mean a bucket object, a tenant scope and an expiry policy for something
 * nobody will ever open again.
 */
export class AssistantAttachmentDto {
  /**
   * Restricted to what Anthropic actually accepts, because the failure is
   * otherwise a rejected request with no useful message: an `image` block
   * takes jpeg/png/gif/webp only, and a PDF must travel as a `document`
   * block (see ClaudeAdapter). Letting a .heic through — which is what an
   * iPhone produces by default — would fail at the provider rather than
   * here, where the message can say something actionable.
   */
  @ApiProperty({ description: 'MIME-тип: image/jpeg, image/png, image/gif, image/webp або application/pdf.' })
  @IsIn(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'])
  mimeType!: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | 'application/pdf';

  /**
   * Base64, no `data:` prefix.
   *
   * MAX_ATTACHMENT_BASE64 is ~5 MB of encoded text, roughly 3.7 MB of
   * actual file. Chosen against what a phone camera produces (2–4 MB per
   * shot) rather than against the provider's own ceiling: the limit
   * exists so one oversized send cannot stall the request, and a phone
   * photo must comfortably fit inside it.
   */
  @ApiProperty({ description: 'Вміст файла в base64, без префікса data:.' })
  @IsString()
  @MaxLength(MAX_ATTACHMENT_BASE64, { message: 'Файл завеликий — максимум близько 3,5 МБ.' })
  @Matches(/^[A-Za-z0-9+/]+={0,2}$/, { message: 'Вміст не схожий на base64.' })
  data!: string;

  @ApiPropertyOptional({ description: 'Імʼя файла, щоб показати його в чаті.' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  name?: string;
}


/** "вший себе у вебзастосунок" (2026-12-07) — one free-text question for the in-app assistant. Capped because every question becomes a paid API call plus up to MAX_TOOL_ROUNDS tool round-trips. */
export class AskAssistantDto {
  /**
   * Still required even with an attachment. "Що це?" is one word and
   * costs the user nothing, while a bare image leaves the model guessing
   * whether it was asked to identify the part, read the drawing, or
   * check stock — three different answers from the same photo.
   */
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

  /**
   * Files attached to THIS question only — never replayed with history.
   *
   * Resending an image on every later turn of the conversation would
   * multiply its cost by the length of the thread, for a picture the
   * model already described in words it can simply re-read.
   */
  @ApiPropertyOptional({ type: [AssistantAttachmentDto], description: 'Фото або PDF до цього питання.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => AssistantAttachmentDto)
  attachments?: AssistantAttachmentDto[];
}
