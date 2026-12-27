import type { AgentEvent, OrderPreview, ToolResult } from "../src/domain.ts";

type Tool = Extract<AgentEvent, { tool: string }> & { result?: ToolResult };
export type Turn = {
  q: string;
  body: string;
  tools: Tool[];
  notice?: string;
  rationale?: string;
  preview?: OrderPreview;
  dishes?: Extract<AgentEvent, { dishes: unknown }>["dishes"];
};
const labels: Record<string, string> = {
  max_price: "Price per dish",
  max_eta: "Delivery within",
  min_spice: "Minimum spice",
  max_spice: "Maximum spice",
  veg: "Vegetarian",
  exclude: "Exclude",
  limit: "Restaurant limit",
};
const progress: Record<string, string> = {
  search_restaurants: "Finding eligible dishes",
  view_cart: "Checking your cart",
  get_menu: "Checking the menu",
  preview_order: "Reviewing the total",
  place_order: "Submitting approval",
  update_cart: "Checking the complete selection",
  edit_cart: "Updating your cart",
  add_to_cart: "Adding to your cart",
  cancel_order: "Cancelling your order",
  track_order: "Checking order status",
};
function format(key: string, value: unknown) {
  if (key === "items" && Array.isArray(value))
    return value.map((i) => i.quantity + " × " + i.dish_id).join(", ");
  if (key === "max_price") return "₹" + Number(Number(value).toFixed(2));
  if (key === "max_eta") return value + " min";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(Array.isArray(value) ? value.join(", ") : value).replaceAll(
    "_",
    " ",
  );
}
export function Trace({ tools }: { tools: Tool[] }) {
  const last = tools.at(-1);
  if (!last) return null;
  return (
    <details className="trace">
      <summary>
        <span aria-live="polite">
          {last.result
            ? tools.length +
              " tool " +
              (tools.length === 1 ? "call" : "calls") +
              " · " +
              tools.map((t) => t.tool.replaceAll("_", " ")).join(" → ")
            : (progress[last.tool] || "Checking") + "…"}
        </span>
      </summary>
      {tools.map(({ tool, args, result }, i) => (
        <div key={i}>
          <strong>{tool}</strong>
          <span>{result ? result.ms + " ms" : "Working…"}</span>
          <dl>
            {Object.entries(args)
              .filter(([, v]) => !Array.isArray(v) || v.length)
              .map(([k, v]) => (
                <div key={k}>
                  <dt>{labels[k] || k.replaceAll("_", " ")}</dt>
                  <dd>{format(k, v)}</dd>
                </div>
              ))}
            {result && (
              <div>
                <dt>Result</dt>
                <dd>{result.summary}</dd>
              </div>
            )}
          </dl>
        </div>
      ))}
    </details>
  );
}
