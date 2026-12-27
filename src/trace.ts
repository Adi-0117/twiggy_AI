import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { AgentEvent } from "./domain.ts";
import { Problem } from "./store.ts";
function summarize(value: any): string {
  if (value.restaurants) {
    const count = value.restaurants.reduce(
      (n: number, r: { dishes: unknown[] }) => n + r.dishes.length,
      0,
    );
    return count + " dishes from " + value.restaurants.length + " restaurants";
  }
  if (value.restaurant)
    return value.restaurant.dishes.length + " eligible dishes";
  if (value.status) return value.status.toLowerCase().replaceAll("_", " ");
  if (value.items) {
    const n = value.items.reduce(
      (n: number, i: { quantity: number }) => n + i.quantity,
      0,
    );
    return n
      ? n + (n === 1 ? " item" : " items") + " · ₹" + value.total
      : "Empty cart";
  }
  return value.requires_extra_approval ? "Second approval needed" : "Complete";
}
export function tracedCall(client: Client, emit: (event: AgentEvent) => void) {
  return async (name: string, args: Record<string, unknown> = {}) => {
    const clean = JSON.parse(JSON.stringify(args));
    emit({ tool: name, args: name === "place_order" ? {} : clean });
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    try {
      const r: any = await client.callTool({ name, arguments: clean });
      if (r.isError) throw new Problem(r.content[0].text);
      emit({
        result: { ms: elapsed(), summary: summarize(r.structuredContent) },
      });
      return r.structuredContent;
    } catch (e) {
      emit({ result: { ms: elapsed(), summary: "Failed", failed: true } });
      throw e;
    }
  };
}
