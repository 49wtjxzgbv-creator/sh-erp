import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { AI_PROVIDER_NAMES, AiProviderName } from '../ai-provider-names';

export class UpdateCompanyAiSettingsDto {
  @ApiPropertyOptional({
    enum: AI_PROVIDER_NAMES,
    description: 'Which AI vendor to use (2026-09-06) — switching does NOT carry the API key over, since each vendor needs its own key.',
  })
  @IsOptional()
  @IsIn(AI_PROVIDER_NAMES)
  provider?: AiProviderName;

  @ApiPropertyOptional({
    description:
      "Bring-your-own API key for the currently selected `provider` (Phase 2 §8) — encrypted at rest before storage, never returned in plaintext by any read endpoint. " +
      'Pass an empty string to clear it (Gemini falls back to the platform-provided key; DeepSeek has none, so this becomes non-functional until a new key is set).',
  })
  @IsOptional()
  @IsString()
  @MinLength(0)
  apiKey?: string;

  @ApiPropertyOptional({ description: 'Monthly token quota — null/omitted means unlimited (still subject to the platform default if no BYOK key is set).' })
  @IsOptional()
  @IsInt()
  @Min(0)
  monthlyUsageQuota?: number;

  @ApiPropertyOptional({
    description:
      '"Who we are / what we make" (2026-09-06) — prepended to every AI prompt so the model has baseline context about the business without the user re-explaining it every conversation. Pass an empty string to clear it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  contextText?: string;
}
