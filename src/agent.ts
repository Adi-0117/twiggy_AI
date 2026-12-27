import { cuisineFor, explain } from "./recommendations.ts";
import { runAgent } from "./native.ts";
import { modelEnabled } from "./model.ts";
import { wholeList, canChangeCart } from "./selection.ts";
import { toolsFor } from "./mcp.ts";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { filtersFrom, shown } from "./planner.ts";

import type { AgentEvent, AccountState } from "./domain.ts";
import { tracedCall } from "./trace.ts";
import { account, change, Problem } from "./store.ts";
import { avoid, dishById, restaurants, status } from "./commerce.ts";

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

const facts = (d: any) =>
  `${rupees(d.price)}, ${d.eta_minutes} min, spice ${d.spice_level}/5, rated ${d.rating}`;
const compareBy: Record<lang.Best, (a: any, b: any) => number> = {
  cheapest: (a, b) => a.price - b.price,
  fastest: (a, b) => a.eta_minutes - b.eta_minutes,
  spiciest: (a, b) => b.spice_level - a.spice_level,
  mildest: (a, b) => a.spice_level - b.spice_level,
  "top rated": (a, b) => b.rating - a.rating,
};
const baseName = (d: any) => d.name.replace(/ \(\w+\)$/, "");
const rupees = (n: number) => "₹" + n;
const list = (items: string[]) => items.join(", ").replace(/_/g, " ");

export async function chat(
  token: string,
  text: string,
  s: AccountState,
  send: (event: AgentEvent) => void,
) {
  const client = process.env.VERCEL
    ? new Client({ name: "genie", version: "1.0.0" })
    : await connect(token);
  if (process.env.VERCEL) {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await toolsFor(token).connect(a);
    await client.connect(b);
  }
  let spoken = "";
  const steps: { tool: string; summary: string }[] = [];
  let cards: AccountState["context"]["shown"];
  const emit = (event: AgentEvent) => {
    if ("text" in event) spoken += event.text;
    if ("dishes" in event)
      cards = event.dishes.map(({ id, eta_minutes }) => ({ id, eta_minutes }));
    if ("tool" in event) steps.push({ tool: event.tool, summary: "" });
    if ("result" in event && steps.length)
      steps[steps.length - 1].summary = event.result.summary;
    send(event);
  };
  const say = async (text: string) => {
    for (const c of text.match(/.{1,28}(?:\s|$)|\S+/g) || []) emit({ text: c });
  };
  const call = tracedCall(client, emit);
  // Saves conversation state and keeps the local copy in step.
  const remember = (fn: (s: AccountState) => void) =>
    change(token, (saved) => {
      fn(saved);
      s = saved;
      return true;
    });
  // "Yes" must answer the latest question. Unless this turn ends by asking for
  // approval, an earlier preview is dropped when the turn finishes.
  const original = s.pending?.confirmation_id;
  const hadPreview = !!original;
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
    if (!s.pending) return preview();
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
    const also = s.context.also || [];
    // Check the total first, so that going over a limit leads to a question.
    const sum = (items: any[]) =>
      items.reduce((n, i) => n + dishById(i.dish_id)!.price * i.quantity, 0);
    const total =
      sum([{ dish_id: pick, quantity }, ...also]) + (replace ? 0 : sum(s.cart));
    if (total > s.profile.budget) return overBudget(total);
    if (total > (s.context.limit ?? s.profile.budget))
      return askLimit(total, { pick: true, quantity });
    const quantities = new Map(
      s.cart.map((i) => [i.dish_id, replace ? 0 : i.quantity]),
    );
    for (const i of [{ dish_id: pick, quantity }, ...also])
      quantities.set(i.dish_id, (quantities.get(i.dish_id) ?? 0) + i.quantity);
    await call("update_cart", {
      revision: s.revision,
      items: Array.from(quantities, ([dish_id, quantity]) => ({
        dish_id,
        quantity,
      })),
    });
    await remember((u) => {
      delete u.context.also;
      delete u.context.pick;
      delete u.context.replace;
    });
    return preview();
  }
  const overBudget = (total: number) =>
    say(
      `That comes to ${rupees(total)}, over your ${rupees(s.profile.budget)} profile limit. You can raise it in Preferences. Would you like something cheaper instead?`,
    );
  async function askLimit(total: number, resume: any) {
    await remember((u) => (u.context.resume = resume));
    return say(
      `That comes to ${rupees(total)}, above the ${rupees(s.context.limit ?? s.profile.budget)} you asked for. What new limit should I use?`,
    );
  }
  // Returns to whatever was open, so that a side question never loses it and
  // "yes" still answers the question the user saw last.
  // `named` means the reply has just named the dish or total.
  function tail(named = false) {
    if (s.pending) {
      asksApproval = true;
      return named
        ? "Shall I place the order?"
        : `Shall I place the ${rupees(s.pending.total)} order?`;
    }
    const d = dishById(s.context.pick);
    if (d)
      return s.context.replace
        ? `Shall I start a new cart with ${named ? "it" : d.name}?`
        : `Shall I add ${named ? "it" : d.name} to your cart?`;
    return s.cart.length
      ? "Say “checkout” when you’re ready to order."
      : "What would you like to eat?";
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
      "Your order is " +
        o.status.toLowerCase().replaceAll("_", " ") +
        ": " +
        o.items.map((i: any) => i.quantity + " × " + i.name).join(", ") +
        ".",
    );
  }
  const askCancel = () =>
    say(
      s.orders.length
        ? "I can cancel your latest order until the kitchen starts preparing it. Say “cancel my order” to go ahead."
        : "You have no order to cancel.",
    );
  async function repeatLast() {
    const prev = s.orders.find((o) => !o.cancelled_at);
    if (!prev) return say("No past orders yet. What dish would you like?");
    const i = prev.items[0],
      menu = await call("get_menu", { restaurant_id: i.restaurant_id });
    const again = prev.items.flatMap((i: any) => {
      const d = menu.restaurant.dishes.find((d: any) => d.id === i.id);
      return d
        ? [{ ...d, restaurant: i.restaurant, quantity: i.quantity }]
        : [];
    });
    const [d, ...rest] = again;
    if (!d)
      return say(
        "Your previous dish is unavailable. What else would you like?",
      );
    await remember((u) => {
      u.context = {
        pick: d.id,
        quantity: d.quantity,
        also: rest.map((d: any) => ({ dish_id: d.id, quantity: d.quantity })),
        shown: again
          .slice(0, 3)
          .map((d: any) => ({ id: d.id, eta_minutes: d.eta_minutes })),
      };
      delete u.pending;
    });
    emit({ dishes: again.slice(0, 3) });
    return say(
      "Last time you had " +
        again.map((d: any) => d.quantity + " × " + d.name).join(", ") +
        " from " +
        i.restaurant +
        (rest.length ? ". Add them again?" : ". Add it again?"),
    );
  }
  // Answers from catalogue fields only, and leaves any open preview in place.
  function answer(n: string) {
    asksApproval = hadPreview;
    const position = n.match(/\b(first|second|third)\b/)?.[1];
    const selected =
      position && shown(s)[["first", "second", "third"].indexOf(position)];
    const items = selected
      ? [selected]
      : s.cart.length
        ? s.cart.map((i: any) => dishById(i.dish_id))
        : [dishById(s.context.pick)].filter(Boolean);
    if (!items.length) return say("Which dish do you mean?");
    const asked = lang.mentionedAllergens(n);
    const lines = asked.length
      ? items.map((d: any) => {
          const hit = asked.filter((a) => d.allergens.includes(a));
          return hit.length
            ? d.name + " contains " + list(hit) + "."
            : d.name + " lists no " + list(asked) + ".";
        })
      : items.map(
          (d: any) =>
            `${d.name} from ${restaurants.find((r) => r.id === d.restaurant_id)?.name}: ${rupees(d.price)}, rated ${d.rating}, spice ${d.spice_level}/5, ${d.veg_type}, ${d.allergens.length ? "contains " + list(d.allergens) : "no listed allergens"}.`,
        );
    return say(
      lines.join(" ") +
        (asked.length
          ? " I only know listed allergens, not how the kitchen handles them."
          : "") +
        (s.pending
          ? " Say “yes” to place the order, or tell me what to change."
          : ""),
    );
  }

  // Questions about the cart, the order or what is on screen. Returns false if
  // the topic needs something that is not there, so the search can try instead.
  async function discuss(
    n: string,
    topic: lang.Topic | undefined,
    best?: lang.Best,
  ) {
    if (best) {
      const options = shown(s);
      if (options.length < 2) return false;
      const d = [...options].sort(compareBy[best])[0];
      await remember((u) => {
        u.context.pick = d.id;
        delete u.context.also;
        delete u.pending;
      });
      return say(
        `${d.name} is the ${best} of these: ${facts(d)}. ${tail(true)}`,
      );
    }
    const cart =
      ["time", "price", "cart"].includes(topic!) && s.cart.length
        ? await call("view_cart")
        : null;
    const pick = shown(s).find((d) => d.id === s.context.pick);
    switch (topic) {
      case "thanks":
        return say(
          s.pending || s.context.pick || s.cart.length
            ? "You’re welcome! " + tail()
            : "You’re welcome! Enjoy your meal.",
        );
      case "help":
        return say(
          "I’m Genie, Twiggy’s food assistant. Tell me a dish, mood, budget or allergy and I’ll find something nearby, build your cart, and place, track or cancel the order. I always check with you before ordering. " +
            tail(),
        );
      case "payment":
        return say(
          "There’s nothing to pay: orders here are simulated, so I never ask for card or UPI details. " +
            tail(),
        );
      case "coupon":
        return say(
          "I don’t have any coupons or offers, but I can look for something cheaper. " +
            tail(),
        );
      case "address":
        return say(
          "I can’t change the address from chat. You can edit it in Preferences, which also clears the cart. " +
            tail(),
        );
      case "custom":
        return say(
          "I can’t pass cooking instructions to the kitchen, only choose dishes as listed. " +
            tail(),
        );
      case "restart":
        for (const i of s.cart)
          await call("edit_cart", { dish_id: i.dish_id, quantity: 0 });
        await remember((u) => {
          u.context = {};
          delete u.pending;
        });
        return say(
          "Fresh start: your cart is empty." +
            (s.avoid?.length ? ` I’m still avoiding ${list(s.avoid)}.` : "") +
            " What would you like to eat?",
        );
      case "cart":
        return say(
          cart
            ? `Your cart has ${cart.items.map((i: any) => i.quantity + " × " + i.name).join(", ")} from ${cart.items[0].restaurant}, ${rupees(cart.total)} in total. ${tail(true)}`
            : "Your cart is empty. " + tail(),
        );
      case "time":
        if (!cart && !pick) return false;
        return say(
          `About ${(cart || pick).eta_minutes} minutes once you order. ${tail()}`,
        );
      case "price":
        if (cart) return say(`${rupees(cart.total)} in total. ${tail(true)}`);
        if (!pick) return false;
        return say(`${pick.name} is ${rupees(pick.price)}. ${tail(true)}`);
      case "why":
        if (s.context.missed && !/\b(?:this|that|it)\b/.test(n))
          return say(s.context.missed + tail());
        if (!pick) return false;
        return say(
          `${pick.name} is within your diet, allergy and budget settings: ${facts(pick)}. ${tail(true)}`,
        );
      case "advice":
        if (!pick) return false;
        return say(`I’d go with ${pick.name}: ${facts(pick)}. ${tail(true)}`);
      case "nutrition":
        return say(
          "I don’t have nutrition details, only price, time, spice, ratings and listed allergens. " +
            tail(),
        );
      case "compare":
        if (shown(s).length < 2) return false;
        return say(
          shown(s)
            .map((d, i) => `${i + 1}. ${d.name}: ${facts(d)}.`)
            .join(" ") + " Which one would you like?",
        );
    }
    return false;
  }
  // Picks one of the dishes on screen.
  async function choose(choice: number | "last" | lang.Best) {
    const options = shown(s);
    const d =
      typeof choice === "number"
        ? options[choice]
        : choice === "last"
          ? options.at(-1)
          : [...options].sort(compareBy[choice])[0];
    if (!d)
      return options.length
        ? say(
            `I’ve only shown ${options.length} option${options.length > 1 ? "s" : ""}. Which one would you like?`,
          )
        : false;
    const from = dishById(s.cart[0]?.dish_id)?.restaurant_id;
    const clash = !!from && from !== d.restaurant_id;
    const agreed = !clash || s.context.replace;
    await remember((u) => {
      u.context.pick = d.id;
      u.context.replace = clash;
      delete u.context.also;
    });
    return agreed
      ? addPick()
      : say(
          `${d.name} is from another restaurant, and an order can only use one. Start a new cart with it?`,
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
  async function editCart(kind: "edit" | "swap" | "remove", n: string) {
    const parsed = lang.readRequest(n);
    const price = parsed.max_price;
    const eta = parsed.max_eta;
    const veg = parsed.veg;
    const jain = parsed.jain;
    if (price || eta || veg || jain) {
      await remember((u) => {
        if (price)
          u.context.limit = u.context.max_price = Math.min(
            price,
            u.profile.budget,
          );
        if (eta) u.context.max_eta = eta;
        if (veg) u.context.veg = true;
        if (jain) u.context.jain = true;
        delete u.context.resume;
        delete u.pending;
      });
    }
    const cart = await call("view_cart");
    if (!cart.items.length) {
      const e = lang.editQuantity(n);
      const quantity = e?.quantity;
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
    const i = cartLine(
      cart,

      kind === "swap"
        ? before
        : // "Drop the rice, keep the dal" is about the rice.
          n.replace(/\bkeep .*$/, ""),
    );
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
      quantity = e?.quantity ?? (e?.more ? i.quantity + e.more : 0);
      if (!quantity) return say("How many " + i.name + " would you like?");
    }
    if (kind === "swap") {
      quantity = i.quantity;
      const milder =
        /\bless spicy\b|\bmilder\b|\bkam teekha\b|\bnot (?:so |too )?spicy\b/.test(
          n,
        );
      const max_spice = milder ? i.spice_level - 1 : undefined;
      if (max_spice !== undefined && max_spice < 1)
        return say("This is already the mildest option.");
      const named = lang.dishIn(after || n);
      const query =
        // Without "for", a dish named in the message may be the one to replace.
        named && (after || !i.name.toLowerCase().includes(named))
          ? named
          : undefined;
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
      if (!alt && query) return find(n, "", { only: query });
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
      return overBudget(total);
    if (quantity && total > (s.context.limit ?? s.profile.budget))
      return askLimit(total, change);
    const c = await call("edit_cart", change);
    if (!c.items.length) return say("Your cart is empty.");
    if (alt) await say("Swapped " + i.name + " for " + alt.name + ". ");
    // "Make it 3 and add an idli": finish the second half too.
    const more = n.match(/(?:,| and| then) (?:also )?(add .+)$/)?.[1];
    if (kind === "edit" && more && lang.dishIn(more))
      return find(more, "", { only: more });
    return preview();
  }
  async function newLimit(limit: number) {
    if (limit > s.profile.budget)
      return say(
        `Your profile limit is ${rupees(s.profile.budget)}. Please change it in Preferences first.`,
      );
    const { resume } = s.context;
    await remember((u) => {
      u.context.limit = u.context.max_price = limit;
      delete u.context.resume;
    });
    if (!resume) return preview();
    if ("pick" in resume) return addPick(resume.quantity);
    await call("edit_cart", resume);
    return preview();
  }

  async function find(
    n: string,
    noted: string,
    opts: { only?: string; refine?: boolean; change?: lang.Change } = {},
  ) {
    const cart = await call("view_cart");
    const wanted = filtersFrom(opts.only || text, lang.avoided(n)),
      { filters: f, unsold } = wanted;
    let { quantity, place, dish, without, best } = wanted;
    // A follow-up keeps every earlier wish it does not replace.
    const { context: prev } = s;
    const refine =
      !!opts.refine &&
      !dish &&
      !place &&
      !unsold &&
      !f.cuisine &&
      !!prev.last &&
      // "My friend is allergic to fish" changes nothing about the dish itself.
      !!(
        opts.change ||
        without.length ||
        wanted.noSweets ||
        [
          "max_price",
          "max_eta",
          "min_spice",
          "max_spice",
          "veg",
          "non_veg",
          "jain",
        ].some((k) => f[k])
      );
    const noSweets =
      wanted.noSweets || (!!prev.noSweets && f.cuisine !== "Desserts");
    if (noSweets && f.cuisine === "Desserts") f.cuisine = undefined;

    const change = refine || dish ? opts.change : undefined;
    // With nothing to compare against, "something cheaper" means the cheapest.
    if (!change && opts.change === "cheaper") best ??= "cheapest";
    if (!change && opts.change === "faster") best ??= "fastest";
    if (refine) {
      ({ dish, place } = prev);
      without = [...without, ...(prev.without || [])];
      if (dish?.split(" ").some((w) => without.includes(w))) dish = undefined;
      f.query = [place, dish].filter(Boolean).join(" ") || undefined;
      if (wanted.quantity === 1) quantity = prev.quantity || 1;
      for (const k of ["cuisine", "max_eta", "veg", "non_veg", "jain"] as const)
        f[k] ??= prev[k];
      f.max_price ??= prev.max_price;
      // A relative change replaces the earlier spice range.
      if (!f.min_spice && !f.max_spice && !/spicier|milder/.test(change || ""))
        for (const k of ["min_spice", "max_spice"] as const) f[k] = prev[k];
    }
    const base = refine
      ? shown(s).find((d) => d.id === prev.pick) || cart.items[0] || shown(s)[0]
      : undefined;
    if (base && change === "spicier") {
      f.min_spice = base.spice_level + 1;
      f.max_spice = undefined;
    }
    if (base && change === "milder") {
      f.max_spice = base.spice_level - 1;
      f.min_spice = undefined;
    }
    f.exclude = [...new Set([...f.exclude, ...(s.avoid || [])])];
    if (
      !dish &&
      !f.cuisine &&
      /\b(?:comfort food|freezing outside|cold outside|rainy day|something warming)\b/.test(
        n,
      )
    )
      f.cuisine = "North Indian";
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
      f.jain ||
      best ||
      without.length ||
      wanted.noSweets ||
      refine ||
      // Asked once already: "you choose" now deserves a suggestion.
      (prev.asked && lang.youChoose(n));
    if (!direction && s.pending && !noted) {
      asksApproval = true;
      return say(
        `Say “yes” to place this ${rupees(s.pending.total)} order, or tell me what to change.`,
      );
    }
    if (!direction && s.context.pick && !noted)
      return say("Sorry, I didn’t get that. " + tail());
    if (!direction) {
      if (noted && cart.items.length)
        return say("Nothing left in your cart lists it. " + tail());
      // An allergy alone is still enough to suggest something safe.
      if (!noted && !lang.avoided(n).length)
        return ask(
          prev.asked
            ? "I didn’t quite get that. Try a dish like masala dosa, a mood like spicy or light, or a budget like under ₹200."
            : "What kind of food would you like?",
        );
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
    const items = refine
      ? prev.bundle || []
      : opts.only
        ? []
        : lang.dishesIn(text);
    // The user has moved on, so an old "yes" must not match an old question.
    if (s.pending || s.context.pick || s.context.shown)
      await remember((u) => {
        delete u.pending;
        delete u.context.pick;
        delete u.context.replace;
        delete u.context.also;
        delete u.context.shown;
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
    const has = (d: any, q: string) =>
      q.split(" ").every((w) => d.name.toLowerCase().includes(w));
    const seen: string[] = (refine && prev.seen) || [];
    // "Biryani" asks for a dish, not for anything sold at Biryani Hub.
    const search = async () => {
      const extra: any = { max_price: limit / quantity };
      if (base && change === "cheaper")
        extra.max_price = Math.min(extra.max_price, base.price - 1);
      if (base && change === "faster")
        extra.max_eta = Math.min(f.max_eta ?? Infinity, base.eta_minutes - 1);
      if (
        f.min_spice > 5 ||
        f.max_spice < 0 ||
        extra.max_price <= 0 ||
        extra.max_eta <= 0
      )
        return [];
      if (best || change || without.length) extra.per_restaurant = 25;
      const found = (await flat(extra)).filter(
        (d: any) =>
          (!dish || has(d, dish)) &&
          !without.some((w) => has(d, w)) &&
          !(noSweets && d.cuisine === "Desserts") &&
          !(change === "different" && seen.includes(d.id)),
      );
      if (best) found.sort(compareBy[best]);
      // "Something else" should not be the same dish in another size.
      if (change === "different") {
        const names = seen.map((id) => baseName(dishById(id)));
        const fresh = found.filter((d: any) => !names.includes(baseName(d)));
        return fresh.length ? fresh : found;
      }
      return found;
    };

    const suggest = async (options: any[], extra: any = {}) => {
      await remember((u) => {
        u.context = {
          ...f,
          last: text,
          limit,
          dish,
          place,
          without,
          noSweets,
          pick: options[0].id,
          quantity,
          shown: options
            .slice(0, 3)
            .map(({ id, eta_minutes }) => ({ id, eta_minutes })),
          seen: [...seen, ...options.slice(0, 1).map((d) => d.id)].slice(-40),
          ...extra,
        };
      });
      emit({
        dishes: options.slice(0, 3),
        rationale: extra.bundle
          ? undefined
          : explain(options[0], quantity, limit, f, s.profile),
      });
      return options[0];
    };

    let partial = false;
    if (items.length > 1) {
      const done = await several(items);
      if (done) return;
    }
    let hits = unsold ? [] : await search();
    // A category the model inferred is a hint. Drop it before giving up.
    if (!hits.length && f.cuisine && !refine && wanted.guessedCuisine) {
      f.cuisine = undefined;
      hits = await search();
    }
    if (refine && !hits.length && base) {
      await remember(
        (u) => (u.context.pick = cart.items.length ? undefined : base.id),
      );
      if (change === "different")
        return ask(
          `That’s everything I have${dish ? " for " + dish : " that fits"}. Would you like to try another dish or cuisine?`,
        );
      if (
        !change ||
        base.price * quantity > limit ||
        (f.max_eta && base.eta_minutes > f.max_eta) ||
        (f.jain && !base.jain_friendly) ||
        (f.veg && base.veg_type !== "veg")
      ) {
        await remember((u) => {
          delete u.context.pick;
          Object.assign(u.context, {
            limit,
            max_price: f.max_price,
            max_eta: f.max_eta,
            veg: f.veg,
            jain: f.jain,
          });
        });
        return ask(
          "Nothing fits those restrictions. Would you like to try another dish?",
        );
      }
      const most = {
        cheaper: "cheapest",
        faster: "fastest",
        spicier: "spiciest",
        milder: "mildest",
      };
      return say(
        change
          ? `${base.name} is already the ${most[change]} I have${dish ? " for " + dish : " that fits"}. ${tail(true)}`
          : `Nothing else fits that. ${tail()}`,
      );
    }
    // Changing the only dish in the cart replaces it, once the user agrees.
    if (refine && cart.items.length && hits.length) {
      if (cart.items.length > 1)
        return say(
          `Which dish should I change: ${cart.items.map((d: any) => d.name).join(" or ")}? For example, say “swap the ${baseName(cart.items[0])} for something else”.`,
        );
      const others = hits.filter((d: any) => d.id !== cart.items[0].id);
      if (others.length) {
        const d = await suggest(others, { replace: true });
        return say(
          `How about ${d.name} from ${d.restaurant}: ${facts(d)}. Shall I replace ${cart.items[0].name} with it?`,
        );
      }
    }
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
        const d = await suggest(hits, {
          replace: true,
        });
        return say(
          `Your cart is from ${cart.items[0].restaurant}, and an order can only use one restaurant. I found ${d.name} from ${d.restaurant} for ${rupees(d.price)}. Start a new cart with it?`,
        );
      }
      hits = fits;
    }
    if (hits.length) {
      const pick = await suggest(hits);
      const words = lang.orderWords(n);
      if (!partial && words === "yes") return addPick(quantity);
      return say(
        /\b(?:bhai|mujhe|kuch|chahiye)\b/.test(n)
          ? "Meri pick: " + pick.name + ". Cart mein daalu?"
          : `${change === "different" ? "How about" : "My pick is"} ${quantity > 1 ? quantity + " × " : ""}${pick.name} from ${pick.restaurant}: ${facts(pick)}. ${quantity > 1 ? `That’s ${rupees(pick.price * quantity)} in total. Add them to your cart?` : "Add it to your cart?"}`,
      );
    }
    return noMatch();

    // Several named dishes: one restaurant must sell them all.
    async function several(wanted: { dish: string; quantity: number }[]) {
      const all = await flat({
        query: undefined,
        cuisine: undefined,
        max_price: limit,
        per_restaurant: 25,
      });
      const from = cart.items[0]?.restaurant_id;
      const sets = [...new Set(all.map((d: any) => d.restaurant_id))]
        .map((id) =>
          wanted.map((w) =>
            all.find((d: any) => d.restaurant_id === id && has(d, w.dish)),
          ),
        )
        .filter((set) => set.every(Boolean));
      const cost = (set: any[]) =>
        set.reduce((n, d, i) => n + d.price * wanted[i].quantity, 0);
      const names = wanted.map((w) => w.dish).join(" and ");
      const before = refine && dishById(prev.shown?.[0]?.id)?.restaurant_id;
      const current = sets.find((set) => set[0].restaurant_id === before);
      if (current) {
        const better = sets.filter((set) =>
          change === "cheaper"
            ? cost(set) < cost(current)
            : set !== current && !seen.includes(set[0].id),
        );
        // Without a pairing that fits better, keep the one on offer.
        sets.splice(0, sets.length, ...(better.length ? better : [current]));
        if (!better.length) await say("I have no better match for both. ");
      }
      if (!sets.length) {
        await say(
          `No open restaurant in ${s.profile.city} has ${names} together for you, so let’s start with one. `,
        );
        ({ dish, quantity } = wanted[0]);
        place = f.cuisine = undefined;
        f.query = dish;
        partial = true;
        return false;
      }
      const fits = sets
        .filter(
          (set) =>
            cost(set) + (from === set[0].restaurant_id ? cart.total : 0) <=
            limit,
        )
        .sort(
          (a, b) =>
            Number(b[0].restaurant_id === from) -
              Number(a[0].restaurant_id === from) ||
            b.reduce((n, d) => n + d.rating, 0) -
              a.reduce((n, d) => n + d.rating, 0),
        );
      if (!fits.length) {
        const least = Math.min(...sets.map(cost));
        await say(
          `${names} together cost at least ${rupees(least)}, over your ${rupees(limit)} limit. Would you like fewer dishes or a higher limit?`,
        );
        return true;
      }
      const set = fits[0];
      const replace = !!from && from !== set[0].restaurant_id;
      quantity = wanted[0].quantity;
      dish = wanted[0].dish;
      await suggest(set, {
        replace,
        bundle: wanted,
        also: set
          .slice(1)
          .map((d, i) => ({ dish_id: d.id, quantity: wanted[i + 1].quantity })),
      });
      if (lang.orderWords(n) === "yes" && !replace) await addPick(quantity);
      else
        await say(
          `${set.map((d, i) => wanted[i].quantity + " × " + d.name).join(", ")}, all from ${set[0].restaurant}: ${rupees(cost(set))} in total. ${replace ? "Start a new cart with them?" : "Add them to your cart?"}`,
        );
      return true;
    }
    // Explains the miss, then offers the nearest dish. Never adds it unasked,
    // and never relaxes diet, allergens, time or spice to find one.
    async function noMatch() {
      const label = unsold || dish || place || f.cuisine;
      const ruledOut = (d: any) =>
        without.some((w) => has(d, w)) ||
        (noSweets && d.cuisine === "Desserts");
      const miss =
        "No eligible matches" +
        (label ? " for " + label : "") +
        (without.length ? " without " + without.join(" or ") : "") +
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
        const all = (
          await flat({
            query: undefined,
            cuisine: undefined,
            max_price: 100000,
            per_restaurant: 25,
          })
        ).filter((d: any) => !ruledOut(d));
        const exact = all.filter((d: any) =>
          dish ? has(d, dish) : d.cuisine === f.cuisine,
        );
        if (
          exact.length &&
          !unsold &&
          !place &&
          cheapest(exact).price * quantity > limit
        )
          return say(
            "No match within your limit. " + overLimit(cheapest(exact)),
          );
        // Try the end of the name first: "egg fried rice" → "fried rice" → "rice".
        const parts = dish?.split(" ") || [];
        const similar = [
          ...(place && dish ? [dish] : []),
          ...parts.slice(1).map((_, i) => parts.slice(i + 1).join(" ")),
          ...parts.slice(0, -1).reverse(),
        ];
        if (!similar.length && !unsold && label) {
          const category = f.cuisine || cuisineFor(dish);
          const related = category
            ? all.filter((d: any) => d.cuisine === category)
            : [];
          if (related.length) {
            const lowest = cheapest(related);
            if (lowest.price * quantity > limit)
              return say(miss + why + overLimit(lowest));
            const alternatives = related.filter(
              (d: any) => d.price * quantity <= limit,
            );
            const candidate = await suggest(alternatives, {
              dish: undefined,
              query: undefined,
              cuisine: category,
              replace: !!cart.items.length,
            });
            return say(
              miss +
                why +
                "Another " +
                category +
                " option is " +
                candidate.name +
                " for " +
                rupees(candidate.price * quantity) +
                (cart.items.length
                  ? ". Start a new cart with it?"
                  : ". Would you like that instead?"),
            );
          }
        }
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
            // Later follow-ups refine what was offered, not what is missing.
            dish = q;
            place = undefined;
            f.query = dish;
            f.cuisine = undefined;
            const d = await suggest(found, {
              replace,
              missed:
                `I couldn’t offer ${label}` +
                (blocked
                  ? ` because it conflicts with your ${blocked}. `
                  : ` because no open restaurant in ${s.profile.city} has it within your limits. `),
            });
            return say(
              `${miss}${why}The closest I have is ${quantity > 1 ? quantity + " × " : ""}${d.name} from ${d.restaurant} for ${rupees(d.price * quantity)}. ${replace ? "Start a new cart with it?" : "Would you like that instead?"}`,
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

  // Marks that Genie has asked an open question, so it does not ask twice.
  async function ask(question: string) {
    await remember((u) => (u.context.asked = true));
    return say(question);
  }

  try {
    let n = lang.normalise(text).replace(/[.!]+$/, "");
    const beforeSafety = { cart: s.cart.length > 0, pick: !!s.context.pick };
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

    if (s.context.resume && !noted) {
      const amount = lang.bareAmount(n);
      if (amount) return await newLimit(amount);
      await remember((u) => delete u.context.resume);
    }
    // Rules first. These are the only paths that can place or cancel an order.
    if (s.context.which && lang.approves(n))
      return await say("Which dish should I change?");
    if (lang.approves(n) && s.pending) return await approve();
    let action = lang.recognise(n, beforeSafety);
    // "Cancel my order" drops an open preview first. With none open, it means
    // the order already placed.
    const cancels = action === "cancel" || action === "ask_cancel";
    const active =
      s.orders[0] && !["DELIVERED", "CANCELLED"].includes(status(s.orders[0]));
    const nothingOpen = !s.pending && !s.context.pick && !s.cart.length;
    // "Actually cancel that", with only a placed order it could mean.
    if (
      !action &&
      lang.declines(n) &&
      nothingOpen &&
      active &&
      /\bcancel\b/.test(n)
    )
      return await askCancel();
    if (!action && nothingOpen && active && lang.asksProgress(n))
      return await trackOrCancel("track_order");
    if (lang.declines(n) && (s.pending || !cancels)) {
      const earlier = cancels && s.orders.length > 0;
      await decline();
      return earlier
        ? await say(" Your earlier order is unchanged.")
        : undefined;
    }
    if (lang.approves(n) && action !== "preview" && action !== "usual")
      return s.context.pick || !s.cart.length
        ? await addPick()
        : await preview();
    // Clarify missing references before searching. A quantity alone cannot
    // identify a dish, and "add it" must preserve an existing selection.
    if (
      !s.cart.length &&
      !s.context.shown?.length &&
      !s.context.pick &&
      lang.editQuantity(n) &&
      !lang.readRequest(n).dish
    )
      return await ask("Which dish would you like that quantity of?");
    if (action === "greeting" && !(s.context.asked && lang.youChoose(n))) {
      if (s.context.pick) await remember((u) => delete u.context.pick);
      return await ask(
        "What are you in the mood for — a light meal, something spicy, or dessert?",
      );
    }
    if (
      action === "add_pick" &&
      !wholeList(s, n) &&
      !/\b(?:both|them|all)\b/.test(n) &&
      (s.context.pick || !s.context.shown?.length || s.pending)
    )
      return await addPick();
    if (action === "track") return await trackOrCancel("track_order");
    if (action === "usual") return await repeatLast();
    if (action === "cancel") return await trackOrCancel("cancel_order");
    if (action === "ask_cancel") return await askCancel();
    if (action === "preview") return await preview();
    if (noted && action === "question" && !s.cart.length && !s.context.pick)
      return await say("Would you like another option?");
    const topic = lang.topicIn(n);
    if (
      topic === "restart" ||
      (s.pending &&
        !noted &&
        !lang.readRequest(n).dish &&
        (topic === "coupon" ||
          topic === "payment" ||
          topic === "thanks" ||
          (topic === "time" && !lang.readRequest(n).max_eta)))
    )
      return await discuss(n, topic);
    if (
      action === "edit" &&
      canChangeCart(n, s) &&
      s.cart.length > 1 &&
      !/\b(?:both|each|all|every|and|them)\b/.test(n)
    )
      return await editCart("edit", n);
    if (
      !s.cart.length &&
      lang.editQuantity(n) &&
      s.context.shown?.length &&
      !s.context.pick
    ) {
      if (s.context.shown.length > 1)
        return await say("Which numbered dish should I change?");
    }
    if (
      action === "edit" &&
      canChangeCart(n, s) &&
      !s.cart.length &&
      s.context.pick
    )
      return await editCart("edit", n);
    // A standalone selection refers to the displayed order and prices.
    // Resolve it against those cards before the model can rerank them.
    const selection =
      !action && !noted && !s.context.which && s.context.shown?.length
        ? lang.choiceIn(n)
        : undefined;
    if (selection !== undefined && (await choose(selection)) !== false) return;
    if (modelEnabled() && !s.context.which) {
      if (
        await runAgent(token, text, s, client, call, emit, preview, () =>
          tail(),
        )
      )
        return;
      await reload();
    }
    const group = wholeList(s, n);
    if (group) {
      await remember((u) => {
        delete u.context.pick;
        delete u.context.also;
        delete u.context.replace;
        delete u.pending;
      });
      if (!group.length)
        return await say("Which numbered options would you like?");
      try {
        await call("update_cart", { items: group, revision: s.revision });
        return await preview();
      } catch (e) {
        if (e instanceof Problem)
          return await say(e.message + " Which option would you like instead?");
        throw e;
      }
    }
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
    if (action === "question")
      return noted && !s.cart.length && !s.context.pick
        ? await say("Would you like another option?")
        : await answer(n);
    // Follow-ups about what is on screen. A newly named dish is a new search.
    const r = lang.readRequest(text);
    const named = r.dish;
    const isNew = (d: any) => !d?.name.toLowerCase().includes(named);
    const about = [...shown(s), ...s.cart.map((i: any) => dishById(i.dish_id))];
    const sameTopic = !named || about.some((d) => !isNew(d));
    const avoids = lang.avoided(n).length > 0;
    if (!action && !avoids && sameTopic) {
      const best = /\b(?:which|what)\b/.test(n) ? lang.bestIn(n) : undefined;
      if ((topic || best) && (await discuss(n, topic, best)) !== false) return;
      const choice = lang.choiceIn(n);
      if (choice !== undefined && (await choose(choice)) !== false) return;
    }

    switch (action) {
      case "add_pick":
        return await addPick();
      case "greeting":
        break;
      case "edit":
      case "swap":
      case "remove":
        return await editCart(action, n);
    }

    // "Something cheaper" or "under 200" adjusts what was just suggested.
    const change = lang.changeIn(n);
    const limits = r.max_price || r.max_eta || r.spicy || r.mild || r.veg;
    const short =
      lang.tokens(n).length <= 4 ||
      /^(?:what about|how about|and|but|only|make it|ok but)\b/.test(n);
    if (
      s.context.last &&
      !named &&
      !r.unsold &&
      !r.cuisine &&
      !r.place &&
      (change || r.without.length || (limits && short))
    )
      return await find(n, noted, { refine: true, change });

    return await find(n, noted, { change });
  } finally {
    try {
      await remember((u) => {
        if (
          hadPreview &&
          !asksApproval &&
          u.pending?.confirmation_id === original
        )
          delete u.pending;
        const turn = { user: text, genie: spoken, cards, steps };
        u.talk = [...(u.talk || []), turn].slice(-12);
      });
    } finally {
      await client.close();
    }
  }
}
