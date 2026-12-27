import Anthropic from "@anthropic-ai/sdk";

export const modelEnabled = () => !!process.env.ANTHROPIC_API_KEY;
let client: Anthropic | undefined;

// One forced tool call. Returns its unvalidated input, or null after telling
// the user that the provider failed. Callers must validate every field.
export async function askModel(
  request: {
    system: string;
    tool: Anthropic.Tool;
    content: unknown;
    max_tokens: number;
    timeout: number;
  },
  emit: (event: any) => void,
  failure: string,
): Promise<Record<string, unknown> | null> {
  client ??= new Anthropic({ maxRetries: 1 });
  try {
    const reply = await client.messages.create(
      {
        model: process.env.ANTHROPIC_MODEL || "claude-haiku-4-5-20251001",
        max_tokens: request.max_tokens,
        system: request.system,
        tools: [request.tool],
        tool_choice: { type: "tool", name: request.tool.name },
        messages: [{ role: "user", content: JSON.stringify(request.content) }],
      },
      { timeout: request.timeout },
    );
    emit({ usage: reply.usage });
    const call = reply.content.find((b) => b.type === "tool_use");
    // A reply cut off at max_tokens can hold a partial plan. Do not act on it.
    if (reply.stop_reason === "max_tokens" || !call) return {};
    return call.input as Record<string, unknown>;
  } catch (e) {
    // Status only: provider messages can echo request content.
    console.error(
      "model",
      e instanceof Anthropic.APIError ? (e.status ?? e.name) : "error",
    );
    emit({ notice: failure });
    return null;
  }
}
