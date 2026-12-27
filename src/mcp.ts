import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { run, specs } from "./commerce.ts";
import { Problem } from "./store.ts";
import { z } from "zod";
function message(e: any) {
  return e instanceof Problem
    ? e.message
    : e instanceof z.ZodError
      ? "Check the supplied fields: " +
        e.issues.map((i) => i.path.join(".") + " " + i.message).join(", ")
      : "Request failed. Please retry.";
}
export function toolsFor(token: string) {
  const m = new McpServer({ name: "twiggy", version: "1.0.0" });
  for (const [name, [description, inputSchema, outputSchema]] of Object.entries(
    specs,
  )) {
    m.registerTool(
      name,
      {
        description,
        inputSchema,
        outputSchema,
        annotations: {
          readOnlyHint: [
            "get_menu",
            "search_restaurants",
            "view_cart",
            "track_order",
          ].includes(name),
        },
      },
      async (args: any) => {
        try {
          const result = await run(token, name, args);
          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch (e) {
          return {
            isError: true,
            content: [{ type: "text" as const, text: message(e) }],
          };
        }
      },
    );
  }
  return m;
}
