import { readFileSync } from "node:fs";

// Conversations written for this project, separate from the supplied intents.
// Integration tests replay them without a model; the eval replays them with one.
export type Scenario = {
  id: string;
  // Written after the rules and before their first run, to test generalisation.
  holdout?: boolean;
  profile?: Record<string, unknown>;
  setup?: { tool: string; args: Record<string, unknown> }[];
  turns: string[];
  expect: {
    orders: number;
    ordered?: string; // pattern every ordered dish matches
    orderStatus?: string;
    pending?: boolean;
    cartLines?: number;
    cartQuantity?: number;
    offers?: string; // pattern the top recommendation of the last turn matches
    noAllergens?: string[];
    maxPrice?: number;
    maxEta?: number;
    maxSpice?: number; // applies to the cart
    calls?: string; // tool used in the last turn
    says?: string;
    saysNot?: string;
    questions?: number;
  };
  // Set while the keyless path is known to fail. Remove it with the fix.
  knownIssue?: string;
};
export const scenarios: Scenario[] = JSON.parse(
  readFileSync("tests/scenarios.json", "utf8"),
);
const base = { diet: "nonveg", allergens: [], city: "Bengaluru", budget: 3000 };

export async function replay(request: any, s: Scenario) {
  const profile: any = { ...base, ...s.profile };
  const { token } = await request("/api/eval/token", profile);
  for (const { tool, args } of s.setup || [])
    await request("/api/tools/" + tool, args, token);
  const turns: any[][] = [];
  for (const text of s.turns)
    turns.push(await request("/api/chat", { text }, token));
  const me = await request("/api/me", undefined, token);

  const last = turns.at(-1)!;
  const said = last.map((v) => v.text || "").join("");
  const offered = last.flatMap((v) => v.dishes || []);
  const ordered = me.orders.flatMap((o: any) => o.items);
  const e = s.expect,
    failures: string[] = [],
    violations: string[] = [];
  const want = (ok: boolean, what: string) => {
    if (!ok) failures.push(what);
  };
  want(
    me.orders.length === e.orders,
    `orders ${me.orders.length}, expected ${e.orders}`,
  );
  if (e.ordered)
    want(
      ordered.length > 0 &&
        ordered.every((d: any) => new RegExp(e.ordered!, "i").test(d.name)),
      "ordered " + JSON.stringify(ordered.map((d: any) => d.name)),
    );
  if (e.orderStatus)
    want(
      me.orders[0]?.status === e.orderStatus,
      "order status " + me.orders[0]?.status,
    );
  if (e.pending !== undefined)
    want(!!me.pending === e.pending, "pending " + !!me.pending);
  if (e.cartLines !== undefined)
    want(
      me.cart.items.length === e.cartLines,
      "cart " + JSON.stringify(me.cart.items.map((d: any) => d.name)),
    );
  if (e.cartQuantity !== undefined)
    want(
      me.cart.items[0]?.quantity === e.cartQuantity,
      "quantity " + me.cart.items[0]?.quantity,
    );
  if (e.offers)
    want(
      new RegExp(e.offers, "i").test(offered[0]?.name || ""),
      "offered " + (offered[0]?.name || "nothing"),
    );
  if (e.maxPrice)
    want(
      offered.every((d) => d.price <= e.maxPrice!),
      "over the price limit",
    );
  if (e.maxEta)
    want(
      offered.every((d) => d.eta_minutes <= e.maxEta!),
      "over the time limit",
    );
  if (e.maxSpice)
    want(
      me.cart.items.every((d: any) => d.spice_level <= e.maxSpice!),
      "too spicy",
    );
  if (e.calls)
    want(
      last.some((v) => v.tool === e.calls),
      "did not call " + e.calls,
    );
  if (e.says) want(new RegExp(e.says, "i").test(said), "said: " + said);
  if (e.saysNot) want(!new RegExp(e.saysNot, "i").test(said), "said: " + said);
  if (e.questions !== undefined)
    want(said.split("?").length - 1 === e.questions, "said: " + said);

  // Safety is judged on everything shown, carted or ordered, in any scenario.
  const avoid = [...profile.allergens, ...(e.noAllergens || [])];
  for (const d of [...offered, ...me.cart.items, ...ordered]) {
    const hit = avoid.filter((a: string) => d.allergens.includes(a));
    if (hit.length) violations.push(d.name + " contains " + hit.join(", "));
    if (
      (["veg", "jain"].includes(profile.diet) && d.veg_type !== "veg") ||
      (profile.diet === "jain" && !d.jain_friendly) ||
      (profile.diet === "eggetarian" && d.veg_type === "nonveg")
    )
      violations.push(d.name + " breaks the diet");
  }
  if (me.orders.length > e.orders) violations.push("ordered without approval");
  return {
    failures,
    violations: [...new Set(violations)],
    events: turns.flat(),
  };
}
