import { rankEligible } from "./rank.ts";
import { toolsFor } from "./mcp.ts";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { account, change, Problem, allergies } from "./store.ts";
import { restaurants } from "./commerce.ts";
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
const cuisines = [...new Set(restaurants.map((r) => r.cuisine))];
const planSchema = z.object({
  query: z.string().max(70).optional(),
  cuisine: z.string().optional(),
  quantity: z.number().int().positive().max(100).optional(),
  max_price: z.number().positive().optional(),
  max_eta: z.number().positive().optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  veg: z.boolean().optional(),
  jain: z.boolean().optional(),
  exclude: allergies.optional(),
  clarify: z.string().max(150).optional(),
});
async function interpret(text: string, s: any, emit: any) {
  let model: any = {};
  if (process.env.ANTHROPIC_API_KEY) {
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: AbortSignal.timeout(16000),
        headers: {
          "x-api-key": process.env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_MODEL || "claude-haiku-4-5-20251001",
          max_tokens: 400,
          system:
            "You plan Twiggy food searches. Convert English or Hinglish to English catalogue filters. Query is only specific dish keywords or exact restaurant name, never filler. Do not send a query for general requests. Never pass a time as max_price. Use cuisine for category. Exclude every avoided allergen. Ask one short clarify question only if no useful direction. Never authorize purchases.",
          tools: [
            {
              name: "plan_search",
              description: "Choose constraints for search_restaurants",
              input_schema: {
                type: "object",
                properties: {
                  query: { type: "string" },
                  cuisine: { type: "string", enum: cuisines },
                  quantity: { type: "integer" },
                  max_price: { type: "number" },
                  max_eta: { type: "integer" },
                  min_spice: { type: "integer" },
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
                  clarify: { type: "string" },
                },
              },
            },
          ],
          tool_choice: { type: "tool", name: "plan_search" },
          messages: [
            {
              role: "user",
              content: JSON.stringify({
                previous: s.context.last,
                request: text,
              }),
            },
          ],
        }),
      });
      if (!r.ok) throw Error();
      const data: any = await r.json();
      emit({ usage: data.usage });
      model = planSchema.parse(
        data.content.find((b: any) => b.type === "tool_use").input,
      );
    } catch {
      emit({ notice: "Claude unavailable · using local search" });
    }
  }
  const n = text
    .toLowerCase()
    .replace(/(\d),(?=\d)/g, "$1")
    .replace(/,/g, " ")
    .replace(/biryanis/g, "biryani");
  const exclude = new Set<string>(model.exclude || []);
  for (const [a, word] of Object.entries({
    peanut: "peanuts?|moongfali",
    tree_nut: "tree nuts?",
    dairy: "dairy|milk",
    gluten: "gluten",
    soy: "soya?",
    egg: "eggs?",
    shellfish: "shellfish",
  })) {
    if (
      new RegExp(
        "(?:no |without |avoid |allergic to |allergy to |bina )(?:any )?(?:" +
          word +
          ")|(?:" +
          word +
          ")[ -]?(?:free|allergy|nahi|bilkul nahi)",
      ).test(n)
    )
      exclude.add(a);
  }
  const price =
    n.match(/(\d+)\s*(?:rupees|ke andar|se kam)/)?.[1] ||
    n
      .replace(/within (\d+)\s*min/g, "$1 min")
      .match(
        /(?:under|below|budget|within|less than|up to|max|₹)\s*(?:₹|rs\.?)?\s*(\d+)/,
      )?.[1] ||
    n.match(/(\d+)\s*(?:rupees|ke andar|se kam)/)?.[1];
  const time = n.match(/(\d+)\s*(?:min|minute)/)?.[1];
  const count = n.match(
    /(?:order |get |^)(\d+)\s+(?!min|rupee|ke andar|se kam)/,
  )?.[1];
  const quantity = count
    ? +count
    : /\b(two|do plate|do dosa)\b/.test(n)
      ? 2
      : model.quantity || 1;
  const cuisine =
    cuisines.find((c) => n.includes(c.toLowerCase())) ||
    (/dessert|meetha|sweet dish/.test(n)
      ? "Desserts"
      : /light|healthy/.test(n)
        ? "Healthy"
        : model.cuisine);
  const named = restaurants.find((r) => n.includes(r.name.toLowerCase()));
  const dish = n.match(
    /chicken biryani|paneer biryani|egg fried rice|prawn curry|masala dosa|butter chicken|paneer|dosa|idli|noodles|pizza|pasta|burger|thali|salad|sambar|prawn|chicken|biryani|gulab jamun|vada pav|rasmalai|lemon rice|khichdi/,
  )?.[0];
  const query =
    named?.name || n.match(/from ([\w ]+? \d+)/)?.[1] || dish || model.query;
  const mild = /not spicy|no spice|mild|kam teekha/.test(n);
  const min_spice = mild
    ? undefined
    : /spicy|teekha|tikha/.test(n)
      ? 4
      : model.min_spice;
  const veg =
    (/\bveg(etarian)?\b/.test(n) && !n.includes("non-veg")) || model.veg;
  const jain = n.includes("jain") || model.jain;
  return {
    quantity,
    clarify: model.clarify,
    filters: {
      query,
      cuisine,
      max_spice: mild ? 2 : undefined,
      max_price: price ? Number(price) : model.max_price,
      max_eta: time ? +time : model.max_eta,
      veg,
      jain,
      min_spice,
      exclude: [...exclude],
    },
  };
}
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
  const preview = async () => {
    const p = await call("preview_order");
    emit({ preview: p });
    await say(
      "Total ₹" +
        p.total +
        " · " +
        p.eta_minutes +
        " min. " +
        (p.requires_extra_approval ? "Above ₹2,000. I’ll ask twice. " : "") +
        "Place this order?",
    );
  };
  try {
    const n = text
      .trim()
      .toLowerCase()
      .replace(/[.!?]+$/, "");
    if (
      /^(yes|confirm|yes,? place it|place it|haan|ha|haan kar do|confirm order|yes,? confirm)$/.test(
        n,
      ) &&
      s.pending
    ) {
      const o = await call("place_order", {
        confirmation_id: s.pending.confirmation_id,
        extra_confirmed: !!s.pending.second,
      });
      if (!o.order_id)
        return say(
          "This order costs ₹" +
            o.total +
            ", above ₹2,000. Confirm once more to place it?",
        );
      return say("Order placed! I’ll keep you updated here.");
    }
    if (/^(no|nope|stop|nahi|cancel preview)$/.test(n)) {
      await change(token, (u) => {
        delete u.pending;
        delete u.context.pick;
        return true;
      });
      return say("No order placed. You can still edit your cart.");
    }
    if (
      /^(?:track(?: my order)?|where is my order|order status|cancel (?:my )?order)$/.test(
        n,
      )
    ) {
      if (!s.orders.length) return say("No orders to track yet.");
      const o = await call(
        n.includes("cancel") ? "cancel_order" : "track_order",
        { order_id: s.orders[0].order_id },
      );
      return say(
        "Your order is " + o.status.toLowerCase().replaceAll("_", " ") + ".",
      );
    }
    if (
      /^(preview|checkout|check out|place order|place my order|order now)$/.test(
        n,
      )
    )
      return await preview();
    if (s.pending)
      await change(token, (u) => {
        delete u.pending;
        return true;
      });
    if (!/^(yes|add it|the first one|add that|haan)$/.test(n) && s.context.pick)
      await change(token, (u) => {
        delete u.context.pick;
        return true;
      });
    const cart = await call("view_cart");
    const edit = n.match(
      /^(?:make (?:it|that)|change (?:it|quantity) to) (two|one|three|four|\d+)/,
    );
    const swap = /swap|replace|less spicy|milder/.test(n);
    if (edit || swap || /^remove/.test(n)) {
      const refs = cart.items.filter(
        (i: any) =>
          cart.items.length === 1 ||
          i.name
            .toLowerCase()
            .split(" ")
            .some((w: string) => w.length > 3 && n.includes(w)),
      );
      if (edit && !cart.items.length && s.context.pick) {
        const count =
          ({ one: 1, two: 2, three: 3, four: 4 } as any)[edit[1]] ||
          Number(edit[1]);
        await call("add_to_cart", { dish_id: s.context.pick, quantity: count });
        return await preview();
      }
      if (refs.length !== 1) return say("Which dish do you mean?");
      const i = refs[0],
        quantity = edit
          ? ({ one: 1, two: 2, three: 3, four: 4 } as any)[edit[1]] ||
            Number(edit[1])
          : swap
            ? i.quantity
            : 0;
      let replacement_id;
      if (swap) {
        const max_spice = /less spicy|milder/.test(n) ? i.spice_level - 1 : 5;
        if (max_spice < 0) return say("This is already the mildest option.");
        const menu = await call("get_menu", {
          restaurant_id: i.restaurant_id,
          max_spice,
          query:
            n
              .split(/ for | with /)[1]
              ?.replace(/something less spicy|something milder/, "") ||
            undefined,
          exclude: s.context.exclude,
          veg: s.context.veg,
          jain: s.context.jain,
          max_eta: s.context.max_eta,
        });
        const alt = menu.restaurant.dishes.find((d: any) => d.id !== i.id);
        if (!alt) return say("No matching swap here. Try another restaurant?");
        replacement_id = alt.id;
        if (cart.total + (alt.price - i.price) * quantity > s.context.limit)
          return say(
            "That swap exceeds your current budget. What new limit should I use?",
          );
      }
      if (cart.total + (quantity - i.quantity) * i.price > s.context.limit)
        return say(
          "That exceeds your current budget. What new limit should I use?",
        );
      const c = await call("edit_cart", {
        dish_id: i.id,
        quantity,
        replacement_id,
      });
      if (!c.items.length) return say("Your cart is empty.");
      return await preview();
    }
    if (/usual|last order|yesterday/.test(n)) {
      const prev = s.orders.find((o: any) => !o.cancelled_at);
      if (!prev) return say("No past orders yet. What dish would you like?");
      const i = prev.items[0],
        menu = await call("get_menu", { restaurant_id: i.restaurant_id });
      const d = menu.restaurant.dishes.find((d: any) => d.id === i.id);
      if (!d)
        return say(
          "Your previous dish is unavailable. What else would you like?",
        );
      await change(token, (u) => {
        u.context = { pick: d.id, quantity: 1 };
        return true;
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
    if (
      /^(something nice|make it two|hi|hello|anything|i am hungry|i.m hungry)$/.test(
        n,
      )
    )
      return say(
        "What are you in the mood for — a light meal, something spicy, or dessert?",
      );
    if (/^(yes|add it|the first one|add that|haan)$/.test(n)) {
      if (!s.context.pick) return say("Which dish would you like to add?");
      await call("add_to_cart", {
        dish_id: s.context.pick,
        quantity: s.context.quantity || 1,
      });
      return await preview();
    }
    const { quantity, filters: f, clarify } = await interpret(text, s, emit);
    if (cart.items.length) {
      f.exclude = [...new Set([...f.exclude, ...(s.context.exclude || [])])];
      f.veg = f.veg || s.context.veg;
      f.jain = f.jain || s.context.jain;
      f.max_price = f.max_price || s.context.limit;
      f.max_eta = f.max_eta || s.context.max_eta;
    }
    if (clarify && !f.query && !f.cuisine && !f.min_spice) return say(clarify);
    if (f.max_price && f.max_price > s.profile.budget)
      return say(
        "Your profile limit is ₹" +
          s.profile.budget +
          ". Please change it in Preferences first.",
      );
    const limit = Math.min(f.max_price || s.profile.budget, s.profile.budget);
    if (
      !f.query &&
      !f.cuisine &&
      !f.min_spice &&
      !f.max_spice &&
      !f.max_price &&
      !f.veg &&
      !f.jain &&
      !f.exclude.length &&
      !f.max_eta
    )
      return say("What kind of food would you like?");
    if (limit <= cart.total)
      return say(
        "Your cart already reaches the budget. Edit your cart or update your limit?",
      );
    const result = await call("search_restaurants", {
      limit: 20,
      ...f,
      max_price: (limit - cart.total) / quantity,
    });
    const list = result.restaurants
      .filter(
        (r: any) => !cart.items.length || cart.items[0].restaurant_id === r.id,
      )
      .flatMap((r: any) =>
        r.dishes.map((d: any) => ({ ...d, restaurant: r.name })),
      )
      .sort(
        (a: any, b: any) =>
          b.rating - a.rating || a.eta_minutes - b.eta_minutes,
      );
    if (!list.length) {
      if (f.exclude.length || s.profile.allergens.length) {
        const safety = [...new Set([...f.exclude, ...s.profile.allergens])];
        if (
          (safety.includes("shellfish") && /prawn|crab|shrimp/.test(n)) ||
          (safety.includes("egg") && /egg fried rice/.test(n))
        )
          return say(
            "No eligible matches. That dish conflicts with your allergy settings. Would you like a different dish?",
          );
      }
      if (quantity > 1) {
        const broad = await call("search_restaurants", {
          ...f,
          max_price: 100000,
        });
        const cheapest = Math.min(
          ...broad.restaurants.flatMap((r: any) =>
            r.dishes.map((d: any) => d.price * quantity),
          ),
        );
        if (isFinite(cheapest))
          return say(
            "A matching order costs ₹" +
              cheapest +
              ", over your ₹" +
              limit +
              " limit. " +
              (cheapest > 2000
                ? "Above ₹2,000 I’ll need a second confirmation too. "
                : "") +
              "Would you like to change your budget or quantity?",
          );
      }
      return say(
        "No eligible matches here. I won’t relax your diet or allergy restrictions. Would you like another dish or cuisine?",
      );
    }
    const ranked = await rankEligible(text, list, emit);
    const pick = ranked[0];
    await change(token, (u) => {
      u.context = { ...f, last: text, limit, pick: pick.id, quantity };
      return true;
    });
    emit({ dishes: ranked.slice(0, 3) });
    if (
      !/do not|don't|dont|never|mat |don't order|only show|just show/.test(n) &&
      /\border\b|mangwa|manga do|add (?:a |one |two )?/.test(n)
    ) {
      await call("add_to_cart", { dish_id: pick.id, quantity });
      await say("Added " + quantity + " × " + pick.name + ". ");
      return await preview();
    }
    return say(
      /bhai|mujhe|kuch|chahiye/.test(n)
        ? "Meri pick: " + pick.name + ". Cart mein daalu?"
        : "My pick is " +
            pick.name +
            " from " +
            pick.restaurant +
            ". Add it to your cart?",
    );
  } finally {
    await client.close();
  }
}
