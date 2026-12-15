import { Injectable, Logger } from '@nestjs/common';
import { AiContentPart, AiGenerateResult, AiMessage, AiProviderException, AiProviderPort, AiToolDeclaration } from './ai-provider.port';

/**
 * Anthropic Claude (2026-12-07, user request: "я хочу щоб саме ти був тобто
 * ти клод") — the Messages API, https://api.anthropic.com/v1/messages.
 *
 * Third adapter behind the same port, which is exactly what that port's own
 * header comment promised: "swapping vendors later is purely additive (a new
 * adapter + a provider binding change)". Nothing outside this file knows
 * Claude exists.
 *
 * Two shape mismatches to translate, both the same kind DeepSeekAdapter
 * already deals with:
 *
 *  - Anthropic carries the system prompt in its own top-level `system`
 *    field, not as a message. The port has no system role (see AiMessage),
 *    and every caller here passes instructions as the FIRST user message, so
 *    that first message is lifted into `system` — otherwise the model reads
 *    standing instructions as something the user just said.
 *  - Tool results are `tool_result` blocks keyed by `tool_use_id`. The port
 *    has no id concept (Gemini pairs functionCall/functionResponse by
 *    position), so ids are synthesised here and matched back the same way
 *    DeepSeekAdapter synthesises OpenAI's `tool_call_id`: by REMEMBERING
 *    the ids emitted for the preceding assistant turn and consuming them,
 *    in order, for the responses that follow.
 *
 *    The first version paired by part index instead — `call_<turn>_<part>`
 *    on both sides — which silently desynchronised the moment a model turn
 *    opened with text, because then the calls sit at part 1..n while the
 *    responses start at part 0. Anthropic returns text before tool_use
 *    almost every time, so that was wrong in the common case rather than
 *    an edge case; caught 2026-12-08 by replaying the real shape.
 */
@Injectable()
export class ClaudeAdapter implements AiProviderPort {
  private readonly logger = new Logger(ClaudeAdapter.name);

  private get apiBaseUrl(): string {
    return process.env.AI_CLAUDE_API_BASE_URL || 'https://api.anthropic.com';
  }

  private get model(): string {
    return process.env.AI_CLAUDE_MODEL || 'claude-sonnet-5';
  }

  /** Anthropic requires an explicit cap; tool-calling answers here are short, and a runaway generation should cost a sentence, not a page. */
  private get maxTokens(): number {
    return Number(process.env.AI_CLAUDE_MAX_TOKENS || 2048);
  }

  private toAnthropic(contents: AiMessage[]): { system?: string; messages: Array<Record<string, unknown>> } {
    const working = [...contents];
    let system: string | undefined;
    // Callers put standing instructions in the first user message (see this
    // file's header) — Anthropic wants them in `system` instead.
    if (working.length > 1 && working[0].role === 'user') {
      const firstText = working[0].parts.map((p) => p.text ?? '').join('').trim();
      if (firstText) {
        system = firstText;
        working.shift();
      }
    }

    const messages: Array<Record<string, unknown>> = [];
    // Ids emitted by the most recent assistant turn, waiting to be claimed
    // by the tool results that answer them.
    let pendingToolUseIds: string[] = [];
    let idCounter = 0;

    working.forEach((message) => {
      let responseIndex = 0;
      const blocks: Array<Record<string, unknown>> = [];
      const turnToolUseIds: string[] = [];
      message.parts.forEach((part) => {
        if (part.text) blocks.push({ type: 'text', text: part.text });
        if (part.inlineData) {
          // Gemini takes any attachment as inline bytes; Anthropic splits
          // them — an `image` block accepts only jpeg/png/gif/webp, and a
          // PDF has to go in a `document` block or the API rejects the
          // whole request. The ERP assistant lets people attach a PDF
          // (`askFullAssistant`'s fileMimeType), so both paths are needed.
          const isPdf = part.inlineData.mimeType === 'application/pdf';
          blocks.push({
            type: isPdf ? 'document' : 'image',
            source: { type: 'base64', media_type: part.inlineData.mimeType, data: part.inlineData.data },
          });
        }
        if (part.functionCall) {
          const id = `call_${idCounter++}`;
          turnToolUseIds.push(id);
          blocks.push({
            type: 'tool_use',
            id,
            name: part.functionCall.name,
            input: part.functionCall.args ?? {},
          });
        }
        if (part.functionResponse) {
          // Claims the next unanswered call from the preceding assistant
          // turn. Falls back to a fresh id only if a caller sends a
          // response with no call before it — malformed input that
          // Anthropic will reject anyway, but which must not crash here.
          const id = pendingToolUseIds[responseIndex++] ?? `call_${idCounter++}`;
          blocks.push({
            type: 'tool_result',
            tool_use_id: id,
            content: JSON.stringify(part.functionResponse.response ?? {}),
          });
        }
      });
      if (blocks.length > 0) {
        messages.push({ role: message.role === 'model' ? 'assistant' : 'user', content: blocks });
      }
      // A turn that made calls hands its ids to the next turn; a turn that
      // answered them clears the slate.
      if (turnToolUseIds.length > 0) pendingToolUseIds = turnToolUseIds;
      else if (responseIndex > 0) pendingToolUseIds = [];
    });

    return { system, messages };
  }

  async generateContent(contents: AiMessage[], apiKey: string, tools?: AiToolDeclaration[]): Promise<AiGenerateResult> {
    if (!apiKey) {
      throw new AiProviderException('Не налаштовано ключ Claude (Anthropic API key).');
    }

    const { system, messages } = this.toAnthropic(contents);
    const payload: Record<string, unknown> = { model: this.model, max_tokens: this.maxTokens, messages };
    if (system) payload.system = system;
    if (tools && tools.length > 0) {
      payload.tools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        // Anthropic calls the JSON-schema field `input_schema`; the port's
        // `parameters` is already JSON-schema-shaped, so it passes straight
        // through like it does for the other two providers.
        input_schema: t.parameters,
      }));
    }

    let res: Response;
    try {
      res = await fetch(`${this.apiBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      throw new AiProviderException(`Не вдалося звернутися до Claude: ${err instanceof Error ? err.message : err}`);
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      // The key itself must never reach a log or a user-facing message.
      this.logger.warn(`Claude API ${res.status}: ${body.slice(0, 300)}`);
      if (res.status === 401 || res.status === 403) throw new AiProviderException('Ключ Claude відхилено (401/403).');
      if (res.status === 429) throw new AiProviderException('Claude: перевищено ліміт запитів, спробуйте за хвилину.');
      throw new AiProviderException(`Claude повернув помилку ${res.status}.`);
    }

    const json = (await res.json()) as {
      content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
      // Anthropic reports the two halves separately and has no
      // `total_tokens` of its own, unlike Gemini's `totalTokenCount`
      // and DeepSeek's `total_tokens`.
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const parts: AiContentPart[] = [];
    for (const block of json.content ?? []) {
      if (block.type === 'text' && block.text) parts.push({ text: block.text });
      if (block.type === 'tool_use' && block.name) parts.push({ functionCall: { name: block.name, args: block.input ?? {} } });
    }

    const promptTokens = json.usage?.input_tokens ?? 0;
    const completionTokens = json.usage?.output_tokens ?? 0;

    return {
      message: { role: 'model', parts },
      usage: {
        promptTokens,
        completionTokens,
        /*
         * Summed here because Anthropic does not send a total and
         * `totalTokens` is the ONLY field that reaches storage:
         * `AiActionsService#logUsage` writes `usage?.totalTokens` into
         * `AiUsageLog.tokensUsed`, and `monthlyUsageQuota` is enforced by
         * summing that column. Leaving it undefined (as this adapter did
         * from 2026-12-14 until 2026-12-15) logged null for every Claude
         * call, so a company's monthly cap silently never fired — the
         * usage screen showed blanks, which is how it was noticed.
         */
        totalTokens: promptTokens + completionTokens,
      },
    };
  }
}
