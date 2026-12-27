import { rankEligible } from "./rank.ts";
import { toolsFor } from "./mcp.ts";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { account, change, Problem, allergies } from "./store.ts";
import { avoid, dishById, restaurants } from "./commerce.ts";
import { askModel, modelEnabled } from "./model.ts";
import * as lang from "./language.ts";
export async function connect(
  token: string,
  url = "http://127.0.0.1:" + (process.env.PORT || 3000),
) {
  const client = new Client({ name: "genie", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/mcp", url), {
      requestInit: { headers: { Authorization: "Bearer " + token } },
    }),
  );
  return client;
}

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
  clarify: z.string(),
};
type Plan = {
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
  " query is only specific dish keywords or an exact restaurant name; omit it for general requests. Never pass a time as max_price. Use cuisine for a category. exclude lists every allergen the user avoids." +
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
      clarify: { type: "string" },
    },
    required: ["intent"],
  },
};
async function plan(text: string, s: any, emit: any): Promise<Plan> {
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
          cart: s.cart.map((i: any) => dishById(i.dish_id)?.name),
          has_past_order: s.orders.length > 0,
          previous_request: s.context.last,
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
// Explicit words in the message win. The model fills in what the rules missed.
function filtersFrom(text: string, p: Plan, avoids: string[]) {
  const r = lang.readRequest(text),
    guess = lang.cleanQuery(p.query);
  const place = r.place || guess.place,
    dish = r.dish || (r.unsold ? undefined : guess.dish),
    unsold = r.unsold || (dish || place ? undefined : guess.unsold);
  return {
    quantity: r.quantity || p.quantity || 1,
    place,
    dish,
    unsold,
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
const rupees = (n: number) => "₹" + n;
const list = (items: string[]) => items.join(", ").replace(/_/g, " ");

export async function chat(token: string, text: string, s: any, emit: any) {
  const client = process.env.VERCEL
    ? new Client({ name: "genie", version: "1.0.0" })
    : await connect(token);
  if (process.env.VERCEL) {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await toolsFor(token).connect(a);
    await client.connect(b);
  }
  const say = async (text: string) => {
    for (const c of text.match(/.{1,28}(?:\s|$)|\S+/g) || []) emit({ text: c });
  };
  async function call(name: string, args: any = {}) {
    const clean = JSON.parse(JSON.stringify(args));
    emit({ tool: name, args: name === "place_order" ? {} : clean });
    const r: any = await client.callTool({ name, arguments: clean });
    if (r.isError) throw new Problem(r.content[0].text);
    return r.structuredContent;
  }
  // Saves conversation state and keeps the local copy in step.
  const remember = (fn: (s: any) => void) =>
    change(token, (saved) => {
      fn(saved);
      s = saved;
      return true;
    });
  // "Yes" must answer the latest question. Unless this turn ends by asking for
  // approval, an earlier preview is dropped when the turn finishes.
  const hadPreview = !!s.pending;
  let asksApproval = false;
  const reload = async () => (s = (await account(token)).state);

  async function preview() {
    const p = await call("preview_order");
    asksApproval = true;
    emit({ preview: p });
    return say(
      p.items.map((i: any) => i.quantity + " × " + i.name).join(", ") +
        ". Total " +
        rupees(p.total) +
        " · " +
        p.eta_minutes +
        " min. " +
        (p.requires_extra_approval ? "Above ₹2,000. I’ll ask twice. " : "") +
        "Place this order?",
    );
  }
  async function approve() {
    if (s.pending.expires_at < Date.now()) {
      await say("That preview expired, so here is a fresh one. ");
      return preview();
    }
    const o = await call("place_order", {
      confirmation_id: s.pending.confirmation_id,
      extra_confirmed: !!s.pending.second,
    });
    asksApproval = !o.order_id;
    return say(
      o.order_id
        ? "Order placed! I’ll keep you updated here."
        : "This order costs " +
            rupees(o.total) +
            ", above ₹2,000. Confirm once more to place it?",
    );
  }
  async function decline() {
    await remember((u) => {
      delete u.pending;
      delete u.context.pick;
      delete u.context.replace;
      delete u.context.resume;
    });
    return say(
      hadPreview || s.cart.length
        ? "No order placed. You can still edit your cart."
        : "No problem. Tell me when you’d like something else.",
    );
  }
  async function addPick(quantity = s.context.quantity || 1) {
    const { pick, replace } = s.context;
    // Already added on the previous turn: show the cart instead of adding twice.
    if (!pick && s.cart.length) return preview();
    if (!pick) return say("Which dish would you like to add?");
    if (replace)
      for (const i of s.cart)
        await call("edit_cart", { dish_id: i.dish_id, quantity: 0 });
    await call("add_to_cart", { dish_id: pick, quantity });
    await remember((u) => {
      delete u.context.pick;
      delete u.context.replace;
    });
    return preview();
  }
  async function trackOrCancel(tool: "track_order" | "cancel_order") {
    if (!s.orders.length)
      return say(
        tool === "track_order"
          ? "No orders to track yet."
          : "You have no order to cancel.",
      );
    const o = await call(tool, { order_id: s.orders[0].order_id });
    return say(
      "Your order is " + o.status.toLowerCase().replaceAll("_", " ") + ".",
    );
  }
  const askCancel = () =>
    say(
      s.orders.length
        ? "I can cancel your latest order until the kitchen starts preparing it. Say “cancel my order” to go ahead."
        : "You have no order to cancel.",
    );
  async function repeatLast() {
    const prev = s.orders.find((o: any) => !o.cancelled_at);
    if (!prev) return say("No past orders yet. What dish would you like?");
    const i = prev.items[0],
      menu = await call("get_menu", { restaurant_id: i.restaurant_id });
    const d = menu.restaurant.dishes.find((d: any) => d.id === i.id);
    if (!d)
      return say(
        "Your previous dish is unavailable. What else would you like?",
      );
    await remember((u) => {
      u.context = { pick: d.id, quantity: 1 };
      delete u.pending;
    });
    emit({ dishes: [{ ...d, restaurant: i.restaurant }] });
    return say(
      "Last time you had " +
        d.name +
        " from " +
        i.restaurant +
        ". Add it again?",
    );
  }
  // Answers from catalogue fields only, and leaves any open preview in place.
  function answer(n: string) {
    asksApproval = hadPreview;
    const items = s.cart.length
      ? s.cart.map((i: any) => dishById(i.dish_id))
      : [dishById(s.context.pick)].filter(Boolean);
    if (!items.length) return say("Which dish do you mean?");
    const asked = lang.mentionedAllergens(n);
    const facts = asked.length
      ? items.map((d: any) => {
          const hit = asked.filter((a) => d.allergens.includes(a));
          return hit.length
            ? d.name + " contains " + list(hit) + "."
            : d.name + " lists no " + list(asked) + ".";
        })
      : items.map(
          (d: any) =>
            `${d.name}: ${rupees(d.price)}, spice ${d.spice_level}/5, ${d.veg_type}, ${d.allergens.length ? "contains " + list(d.allergens) : "no listed allergens"}.`,
        );
    return say(
      facts.join(" ") +
        (asked.length
          ? " I only know listed allergens, not how the kitchen handles them."
          : "") +
        (s.pending
          ? " Say “yes” to place the order, or tell me what to change."
          : ""),
    );
  }

  // Finds the one cart line the words point to, or null if that is unclear.
  function cartLine(cart: any, about: string) {
    if (cart.items.length === 1) return cart.items[0];
    const said = lang
      .tokens(lang.normalise(about))
      .map((w) => w.replace(/s$/, ""));
    const scored = cart.items
      .map((i: any) => ({
        i,
        score: lang
          .tokens(i.name.toLowerCase())
          .filter((w) => w.length > 2 && said.includes(w.replace(/s$/, "")))
          .length,
      }))
      .sort((a: any, b: any) => b.score - a.score);
    return scored[0]?.score && scored[0].score > (scored[1]?.score || 0)
      ? scored[0].i
      : null;
  }
  async function editCart(
    kind: "edit" | "swap" | "remove",
    n: string,
    p: Plan,
  ) {
    const cart = await call("view_cart");
    if (!cart.items.length) {
      const e = lang.editQuantity(n);
      const quantity = e?.quantity || p.quantity;
      if (kind === "edit" && s.context.pick && quantity)
        return addPick(quantity);
      return say("Your cart is empty. What would you like to order?");
    }
    if (kind === "remove" && /\b(?:all|everything|cart)\b/.test(n)) {
      for (const i of cart.items)
        await call("edit_cart", { dish_id: i.id, quantity: 0 });
      return say("Your cart is empty.");
    }
    // In "swap A for B", only the part before "for" names the cart item.
    const [before, after] = n.split(/ (?:for|with|to|by) (.*)/);
    const i = cartLine(cart, p.cart_item || (kind === "swap" ? before : n));
    if (!i) {
      await remember((u) => (u.context.which = text));
      return say(
        "Which dish do you mean: " +
          cart.items.map((d: any) => d.name).join(" or ") +
          "?",
      );
    }
    let quantity = 0,
      alt: any;
    if (kind === "edit") {
      const e = lang.editQuantity(n);
      quantity = e?.quantity ?? (e?.more ? i.quantity + e.more : p.quantity!);
      if (!quantity) return say("How many " + i.name + " would you like?");
    }
    if (kind === "swap") {
      quantity = i.quantity;
      const milder =
        /\bless spicy\b|\bmilder\b|\bkam teekha\b|\bnot (?:so |too )?spicy\b/.test(
          n,
        );
      const max_spice = milder ? i.spice_level - 1 : p.max_spice;
      if (max_spice !== undefined && max_spice < 1)
        return say("This is already the mildest option.");
      const named = lang.dishIn(after || n);
      const query =
        // Without "for", a dish named in the message may be the one to replace.
        (named && (after || !i.name.toLowerCase().includes(named))
          ? named
          : undefined) || lang.cleanQuery(p.query).dish;
      const menu = await call("get_menu", {
        restaurant_id: i.restaurant_id,
        max_spice,
        query,
        exclude: s.context.exclude,
        veg: s.context.veg,
        jain: s.context.jain,
        max_eta: s.context.max_eta,
      });
      alt = menu.restaurant.dishes.find(
        (d: any) =>
          d.id !== i.id &&
          (!query ||
            query.split(" ").every((w) => d.name.toLowerCase().includes(w))),
      );
      // Not sold here: look elsewhere rather than swap in something unasked.
      if (!alt && query) return find(n, p, "", query);
      if (!alt)
        return say(
          "No matching swap at " + i.restaurant + ". Try another restaurant?",
        );
    }
    const total =
      cart.total - i.quantity * i.price + quantity * (alt || i).price;
    const change = {
      dish_id: i.id,
      quantity,
      ...(alt ? { replacement_id: alt.id } : {}),
    };
    if (total > cart.total && total > s.profile.budget)
      return say(
        `That comes to ${rupees(total)}, over your ${rupees(s.profile.budget)} profile limit. You can raise it in Preferences. Would you like something cheaper instead?`,
      );
    if (total > cart.total && total > s.context.limit) {
      await remember((u) => (u.context.resume = change));
      return say(
        `That comes to ${rupees(total)}, above the ${rupees(s.context.limit)} you asked for. What new limit should I use?`,
      );
    }
    const c = await call("edit_cart", change);
    if (!c.items.length) return say("Your cart is empty.");
    if (alt) await say("Swapped " + i.name + " for " + alt.name + ". ");
    return preview();
  }
  async function newLimit(limit: number) {
    if (limit > s.profile.budget)
      return say(
        `Your profile limit is ${rupees(s.profile.budget)}. Please change it in Preferences first.`,
      );
    const { resume } = s.context;
    await remember((u) => {
      u.context.limit = limit;
      delete u.context.resume;
    });
    await call("edit_cart", resume);
    return preview();
  }

  async function find(n: string, p: Plan, noted: string, only?: string) {
    const cart = await call("view_cart");
    const wanted = filtersFrom(only || text, p, lang.avoided(n)),
      { filters: f, quantity, place, dish, unsold } = wanted;
    f.exclude = [...new Set([...f.exclude, ...p.exclude, ...(s.avoid || [])])];
    const direction =
      f.query ||
      f.cuisine ||
      unsold ||
      f.min_spice ||
      f.max_spice ||
      f.max_price ||
      f.max_eta ||
      f.veg ||
      f.non_veg ||
      f.jain;
    if (!direction && s.pending && !noted) {
      asksApproval = true;
      return say(
        `Say “yes” to place this ${rupees(s.pending.total)} order, or tell me what to change.`,
      );
    }
    if (!direction) {
      if (noted && cart.items.length)
        return say("Nothing left in your cart lists it.");
      // An allergy alone is still enough to suggest something safe.
      if (!noted && !lang.avoided(n).length)
        return say(p.clarify || "What kind of food would you like?");
    }
    if (cart.items.length) {
      f.veg = f.veg || (!f.non_veg && s.context.veg);
      f.jain = f.jain || s.context.jain;
      f.max_price = f.max_price || s.context.limit;
      f.max_eta = f.max_eta || s.context.max_eta;
    }
    const budget = s.profile.budget;
    if (f.max_price && f.max_price > budget)
      return say(
        `Your profile limit is ${rupees(budget)}. Please change it in Preferences first.`,
      );
    const limit = f.max_price || budget;
    // The user has moved on, so an old "yes" must not match an old question.
    if (s.pending || s.context.pick)
      await remember((u) => {
        delete u.pending;
        delete u.context.pick;
        delete u.context.replace;
        delete u.context.resume;
      });

    const flat = async (extra: any) => {
      const found = await call("search_restaurants", {
        limit: 20,
        ...f,
        ...extra,
      });
      return found.restaurants
        .flatMap((r: any) =>
          r.dishes.map((d: any) => ({
            ...d,
            restaurant: r.name,
            cuisine: r.cuisine,
          })),
        )
        .sort(
          (a: any, b: any) =>
            b.rating - a.rating || a.eta_minutes - b.eta_minutes,
        );
    };
    // "Biryani" asks for a dish, not for anything sold at Biryani Hub.
    const search = async () =>
      (await flat({ max_price: limit / quantity })).filter(
        (d: any) =>
          !dish ||
          dish.split(" ").every((w) => d.name.toLowerCase().includes(w)),
      );
    const suggest = async (options: any[], extra: any = {}) => {
      await remember((u) => {
        u.context = {
          ...f,
          last: text,
          limit,
          pick: options[0].id,
          quantity,
          ...extra,
        };
      });
      emit({ dishes: options.slice(0, 3) });
      return options[0];
    };

    let hits = unsold ? [] : await search();
    if (cart.items.length && hits.length) {
      const here = hits.filter(
        (d: any) => d.restaurant_id === cart.items[0].restaurant_id,
      );
      const fits = here.filter(
        (d: any) => cart.total + d.price * quantity <= limit,
      );
      if (!fits.length && here.length)
        return say(
          `Adding ${here[0].name} would take your cart over ${rupees(limit)}. Would you like to swap something instead?`,
        );
      if (!fits.length) {
        const d = await suggest(await rankEligible(text, hits, emit), {
          replace: true,
        });
        return say(
          `Your cart is from ${cart.items[0].restaurant}, and an order can only use one restaurant. I found ${d.name} from ${d.restaurant} for ${rupees(d.price)}. Start a new cart with it?`,
        );
      }
      hits = fits;
    }
    if (hits.length) {
      const pick = await suggest(await rankEligible(text, hits, emit));
      const words = lang.orderWords(n);
      if (words === "yes" || (words === "unclear" && p.intent === "order"))
        return addPick(quantity);
      return say(
        /\b(?:bhai|mujhe|kuch|chahiye)\b/.test(n)
          ? "Meri pick: " + pick.name + ". Cart mein daalu?"
          : `My pick is ${pick.name} from ${pick.restaurant}. Add it to your cart?`,
      );
    }
    return noMatch();

    // Explains the miss, then offers the nearest dish. Never adds it unasked,
    // and never relaxes diet, allergens, time or spice to find one.
    async function noMatch() {
      const label = unsold || dish || place || f.cuisine;
      const miss =
        "No eligible matches" +
        (label ? " for " + label : "") +
        " in " +
        s.profile.city +
        ". ";
      if (place && !dish)
        return say(miss + "Would you like a dish from another restaurant?");
      const blocked = dish && blockedBy(dish);
      const why = blocked ? `That dish conflicts with your ${blocked}. ` : "";
      const overLimit = (d: any) => {
        const total = d.price * quantity;
        return `${quantity > 1 ? quantity + " × " : ""}${d.name} costs ${rupees(total)}, over your ${rupees(limit)} limit. ${total > 2000 ? "Above ₹2,000 I’ll need a second confirmation too. " : ""}Would you like to change your budget${quantity > 1 ? " or quantity" : ""}?`;
      };
      if (label) {
        // One wide search at any price; everything below narrows it locally.
        const all = await flat({
          query: undefined,
          cuisine: undefined,
          max_price: 100000,
          per_restaurant: 25,
        });
        const has = (d: any, q: string) =>
          q.split(" ").every((w) => d.name.toLowerCase().includes(w));
        const exact = all.filter((d: any) =>
          dish ? has(d, dish) : d.cuisine === f.cuisine,
        );
        if (exact.length && !unsold && !place)
          return say(
            "No match within your limit. " + overLimit(cheapest(exact)),
          );
        // Try the end of the name first: "egg fried rice" → "fried rice" → "rice".
        const parts = dish?.split(" ") || [];
        const similar = [
          ...parts.slice(1).map((_, i) => parts.slice(i + 1).join(" ")),
          ...parts.slice(0, -1).reverse(),
          "",
        ];
        for (const affordable of [true, false])
          for (const q of similar) {
            const found = all.filter(
              (d: any) =>
                has(d, q) && (!affordable || d.price * quantity <= limit),
            );
            if (!found.length) continue;
            if (!affordable)
              return say(
                miss +
                  why +
                  "The nearest option: " +
                  overLimit(cheapest(found)),
              );
            const from = cart.items[0]?.restaurant_id;
            const replace =
              !!from &&
              (from !== found[0].restaurant_id || /\binstead\b/.test(n));
            const d = await suggest(found, { replace });
            return say(
              `${miss}${why}The closest I have is ${d.name} from ${d.restaurant} for ${rupees(d.price)}. ${replace ? "Start a new cart with it?" : "Would you like that instead?"}`,
            );
          }
      }
      return say(
        miss +
          why +
          "I won’t relax your diet or allergy restrictions. Would you like another dish or cuisine?",
      );
    }
    function cheapest(found: any[]) {
      return [...found].sort((a, b) => a.price - b.price)[0];
    }
    function blockedBy(name: string) {
      const sample = lang.sampleDish(name);
      if (!sample) return "";
      const avoids = [...s.profile.allergens, ...f.exclude];
      if (sample.allergens.some((a: string) => avoids.includes(a)))
        return "allergy settings";
      const { diet } = s.profile;
      return (diet === "eggetarian" && sample.veg_type === "nonveg") ||
        (["veg", "jain"].includes(diet) && sample.veg_type !== "veg")
        ? "diet"
        : "";
    }
  }

  try {
    let n = lang.normalise(text).replace(/[.!]+$/, "");
    if (s.context.resume) {
      const amount = lang.bareAmount(n);
      if (amount) return await newLimit(amount);
    }
    // Rules first. These are the only paths that can place or cancel an order.
    if (lang.approves(n) && s.pending) return await approve();
    let action = lang.recognise(n, {
      cart: s.cart.length > 0,
      pick: !!s.context.pick,
    });
    // "Cancel my order" drops an open preview first. With none open, it means
    // the order already placed.
    const cancels = action === "cancel" || action === "ask_cancel";
    if (lang.declines(n) && (s.pending || !cancels)) {
      const earlier = cancels && s.orders.length > 0;
      await decline();
      return earlier
        ? await say(" Your earlier order is unchanged.")
        : undefined;
    }
    if (lang.approves(n) && action !== "preview")
      return s.context.pick || !s.cart.length
        ? await addPick()
        : await preview();
    if (s.context.which) {
      const { which } = s.context;
      await remember((u) => delete u.context.which);
      // "The dosa" answers "which dish?", so finish the earlier edit.
      if (!action && lang.tokens(n).length <= 5) {
        const earlier = lang.normalise(which);
        action = lang.recognise(earlier, { cart: true, pick: false });
        if (action) n = earlier + " " + n;
      }
    }
    if (action === "question") return await answer(n);

    // Allergies are saved before anything is searched, added or kept.
    let noted = "";
    const note = async (found: string[]) => {
      if (!found.length) return;
      const { added, removed } = await avoid(token, found);
      await reload();
      if (added.length) noted = `I’ll avoid ${list(added)} in this chat. `;
      if (removed.length)
        noted += `I removed ${removed.join(", ")} from your cart. `;
      if (noted) await say(noted);
    };
    await note(lang.avoided(n));

    switch (action) {
      case "preview":
        return await preview();
      case "add_pick":
        return await addPick();
      case "track":
        return await trackOrCancel("track_order");
      case "cancel":
        return await trackOrCancel("cancel_order");
      case "ask_cancel":
        return await askCancel();
      case "usual":
        return await repeatLast();
      case "greeting":
        if (s.context.pick) await remember((u) => delete u.context.pick);
        return await say(
          "What are you in the mood for — a light meal, something spicy, or dessert?",
        );
      case "edit":
      case "swap":
      case "remove":
        return await editCart(action, n, { exclude: [] });
    }

    // Open wording. The model may name an intent, but approving and cancelling
    // only ever lead to a question here, never to the action itself.
    const p = await plan(text, s, emit);
    const isNew = p.exclude.filter((a) => !(s.avoid || []).includes(a));
    if (p.intent !== "question") await note(isNew);
    switch (p.intent) {
      case "approve":
        asksApproval = hadPreview;
        if (s.pending)
          return await say(
            `Just to be sure: say “yes” to place this ${rupees(s.pending.total)} order, or tell me what to change.`,
          );
        if (s.context.pick) return await addPick();
        if (s.cart.length) return await preview();
        break;
      case "decline":
        // With nothing open to decline, this is about the order already placed.
        if (s.pending || s.context.pick || !s.orders.length)
          return await decline();
        return await askCancel();
      case "cancel_order":
        return await askCancel();
      case "track":
        return await trackOrCancel("track_order");
      case "checkout":
        if (s.cart.length) return await preview();
        break;
      case "repeat_last_order":
        return await repeatLast();
      case "question":
        if (s.cart.length || s.context.pick) return await answer(n);
        break;
      case "change_quantity":
        if (s.cart.length || s.context.pick)
          return await editCart("edit", n, p);
        break;
      case "swap":
        if (s.cart.length) return await editCart("swap", n, p);
        break;
      case "remove":
        if (s.cart.length) return await editCart("remove", n, p);
        break;
    }
    return await find(n, p, noted);
  } finally {
    if (hadPreview && !asksApproval) await remember((u) => delete u.pending);
    await client.close();
  }
}
