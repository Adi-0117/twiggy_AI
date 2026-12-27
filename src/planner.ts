import { z } from "zod";
import { allergies } from "./store.ts";
import { dishById, restaurants } from "./commerce.ts";
import { askModel, modelEnabled } from "./model.ts";
import * as lang from "./language.ts";
import type { AccountState, AgentEvent } from "./domain.ts";
const cuisines = [...new Set(restaurants.map((r) => r.cuisine as string))];
const intents = [
  "search",
  "order",
  "approve",
  "decline",
  "change_quantity",
  "swap",
  "remove",
  "checkout",
  "track",
  "cancel_order",
  "repeat_last_order",
  "question",
  "refine",
  "choose",
  "unsupported",
  "chat",
  "other",
] as const;
// Checked one field at a time: a bad value loses that field, not the plan.
const planFields = {
  intent: z.enum(intents),
  query: z.string().max(70),
  cuisine: z.string().refine((c) => cuisines.includes(c)),
  quantity: z.number().int().min(1).max(100),
  max_price: z.number().positive(),
  max_eta: z.number().positive(),
  min_spice: z.number().int().min(1).max(5),
  max_spice: z.number().int().min(1).max(5),
  veg: z.boolean(),
  jain: z.boolean(),
  cart_item: z.string().max(70),
  change: z.enum(["cheaper", "faster", "spicier", "milder", "different"]),
  choice: z.number().int().min(1).max(3),
  note: z.string(),
  clarify: z.string(),
};
export type Plan = {
  [K in keyof typeof planFields]?: z.infer<(typeof planFields)[K]>;
} & {
  exclude: string[];
};
export function readPlan(input: Record<string, unknown>): Plan {
  const plan: any = { exclude: [] };
  for (const [key, schema] of Object.entries(planFields)) {
    const r = schema.safeParse(input[key]);
    if (r.success) plan[key] = r.data;
  }
  for (const a of Array.isArray(input.exclude) ? input.exclude : []) {
    const r = allergies.safeParse([a]);
    if (r.success) plan.exclude.push(...r.data);
  }
  // Keep one short question, whatever else the model wrote around it.
  if (plan.clarify)
    plan.clarify = plan.clarify
      .match(/[^.!?\n]+\?/)?.[0]
      .trim()
      .slice(0, 200);
  return plan;
}
const SYSTEM =
  "You interpret messages for Twiggy, a food ordering chat. Pick the intent of the request, given the state. Convert English or Hinglish to English catalogue filters." +
  " order means put this food in the cart now; search means show or suggest. approve or decline answer the question Genie is waiting on. change_quantity, swap and remove act on the cart. question asks about a dish already shown or in the cart." +
  " If they dislike the suggestion, use refine with change different; decline means they want to stop." +
  " exclude is only for food the user says they cannot or will not eat, never a guess from taste or mood." +
  " query is only specific dish keywords or an exact restaurant name; omit it for general requests. Never pass a time as max_price. Use cuisine for a category. exclude lists every allergen the user avoids." +
  " refine adjusts the previous request or suggestion and keeps its dish: set change, or only the new limit. choose picks one of the numbered shown dishes: set choice." +
  " unsupported is a food request outside these tools, such as payment, coupons or custom cooking. chat is only small talk or a topic unrelated to food." +
  " A mood, hunger, weather, health or occasion is search, never chat: choose fitting filters instead of asking. Use recent to resolve words like it, that or same." +
  " note is one short warm sentence reacting to what the user said, for a mood, occasion or chat only: no questions, facts, prices, promises or order status. If unrelated to food, it kindly says you only help with food." +
  " For swap, query and max_spice describe the replacement and cart_item names the dish to change." +
  " clarify is one short question, only if the request gives no useful direction. You cannot place, cancel or approve orders.";
const TOOL = {
  name: "plan_turn",
  description: "Report the intent and the search constraints",
  input_schema: {
    type: "object" as const,
    properties: {
      intent: { type: "string", enum: [...intents] },
      query: { type: "string" },
      cuisine: { type: "string", enum: cuisines },
      quantity: { type: "integer" },
      max_price: { type: "number" },
      max_eta: { type: "integer" },
      min_spice: { type: "integer" },
      max_spice: { type: "integer" },
      veg: { type: "boolean" },
      jain: { type: "boolean" },
      exclude: {
        type: "array",
        items: {
          type: "string",
          enum: [
            "peanut",
            "soy",
            "gluten",
            "dairy",
            "tree_nut",
            "egg",
            "shellfish",
          ],
        },
      },
      cart_item: { type: "string" },
      change: {
        type: "string",
        enum: ["cheaper", "faster", "spicier", "milder", "different"],
      },
      choice: { type: "integer" },
      note: { type: "string" },
      clarify: { type: "string" },
    },
    required: ["intent"],
  },
};
export async function plan(
  text: string,
  s: AccountState,
  emit: (event: AgentEvent) => void,
): Promise<Plan> {
  if (!modelEnabled()) return { exclude: [] };
  const input = await askModel(
    {
      system: SYSTEM,
      tool: TOOL,
      content: {
        state: {
          waiting_for: s.pending
            ? "approval to place the order"
            : s.context.pick
              ? "approval to add the suggestion"
              : "nothing",
          suggested: dishById(s.context.pick)?.name,
          shown: shown(s).map(
            (d, i) =>
              `${i + 1}. ${d.name}, ₹${d.price}, ${d.eta_minutes} min, spice ${d.spice_level}/5`,
          ),
          cart: s.cart.map((i: any) => dishById(i.dish_id)?.name),
          has_past_order: s.orders.length > 0,
          recent: s.talk
            ?.slice(-3)
            .map(({ user, genie }: { user: string; genie: string }) => ({
              user: user.slice(0, 200),
              genie: genie.slice(0, 200),
            })),
        },
        request: text,
      },
      max_tokens: 400,
      timeout: 12000,
    },
    emit,
    "Claude unavailable · using local search",
  );
  return readPlan(input || {});
}
// The dishes on screen, in the order the user sees them.
export const shown = (s: AccountState): any[] =>
  (s.context.shown || []).map((d: any) => ({ ...dishById(d.id), ...d }));
// Explicit words in the message win. The model fills in what the rules missed.
export function filtersFrom(text: string, p: Plan, avoids: string[]) {
  const r = lang.readRequest(text),
    guess = lang.cleanQuery(p.query);
  // "Chikn biryani": the model may read more of the dish name than the rules.
  const fuller =
    r.dish && guess.dish?.split(" ").length! > r.dish.split(" ").length
      ? r.dish.split(" ").every((w) => guess.dish!.split(" ").includes(w))
      : false;
  const place = r.place || guess.place,
    dish = fuller ? guess.dish : r.dish || (r.unsold ? undefined : guess.dish),
    // Report a dish as unavailable only if the user asked for it, not when the
    // model described a mood. An emoji has no words to compare.
    said = (w: string) =>
      !/[a-z]/i.test(text) || lang.normalise(text).includes(w),
    unsold =
      r.unsold ||
      (dish || place || !guess.unsold?.split(" ").every(said)
        ? undefined
        : guess.unsold);
  return {
    quantity: r.quantity || p.quantity || 1,
    place,
    dish,
    unsold,
    without: r.without,
    noSweets: r.noSweets,
    guessedCuisine: !r.cuisine,
    best: r.best,
    filters: {
      query: [place, dish].filter(Boolean).join(" ") || undefined,
      // A category the model inferred must not contradict a dish that was named.
      cuisine: r.cuisine || (dish || place ? undefined : p.cuisine),
      max_price: r.max_price || p.max_price,
      max_eta: r.max_eta || p.max_eta,
      min_spice: r.spicy ? 4 : r.mild ? undefined : p.min_spice,
      max_spice: r.mild ? 2 : r.spicy ? undefined : p.max_spice,
      veg: r.veg || (!r.saysNotVeg && p.veg) || undefined,
      non_veg: r.wantsMeat || undefined,
      jain: r.jain || p.jain || undefined,
      exclude: avoids,
    } as any,
  };
}
