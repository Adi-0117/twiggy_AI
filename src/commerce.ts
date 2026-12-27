import type { AccountState, Dish, Restaurant, UserProfile } from "./domain.ts";
import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  addressSchema,
  account,
  change,
  cities,
  uid,
  Problem,
  allergies,
} from "./store.ts";
const read = (n: string) =>
  JSON.parse(readFileSync("data/" + n + ".json", "utf8")) as any[];
export const restaurants: Restaurant[] = read("restaurants").map(
  ({ description, ...safe }) => safe as Restaurant,
);
const dishes: Dish[] = read("dishes");
const byId = new Map(dishes.map((d) => [d.id, d]));
export const dishById = (id?: string) => (id ? byId.get(id) : undefined);
export const allDishes: readonly Dish[] = dishes;
export const baseDishes: string[] = [
  ...new Set(
    dishes.map((d) =>
      d.name.replace(/ \((?:Regular|Combo|Special|Large)\)$/, "").toLowerCase(),
    ),
  ),
];
const restaurant = (id: string) => restaurants.find((r) => r.id === id);
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Problem(message);
}
function travel(p: Pick<UserProfile, "city" | "lat" | "lng">, r: Restaurant) {
  const [lat, lng] = p.lat == null ? cities[p.city] : [p.lat, p.lng!],
    rad = Math.PI / 180;
  const h =
    Math.sin(((lat - r.lat) * rad) / 2) ** 2 +
    Math.cos(lat * rad) *
      Math.cos(r.lat * rad) *
      Math.sin(((lng - r.lng) * rad) / 2) ** 2;
  return Math.ceil((12742 * Math.asin(Math.sqrt(h)) * 60) / 25);
}
function allowed(d: Dish, p: { diet: string; allergens: string[] }) {
  return (
    (p.diet === "nonveg" ||
      (p.diet === "eggetarian"
        ? d.veg_type !== "nonveg"
        : d.veg_type === "veg" && (p.diet !== "jain" || d.jain_friendly))) &&
    !p.allergens.some((a: string) => d.allergens.includes(a))
  );
}
// Allergies stated in chat are enforced exactly like saved ones, in every tool.
export const eater = (s: AccountState) => ({
  ...s.profile,
  allergens: [...new Set([...s.profile.allergens, ...(s.avoid || [])])],
});
export async function avoid(token: string, allergens: string[]) {
  return change(token, (s) => {
    const known = eater(s).allergens;
    const added = allergens.filter((a) => !known.includes(a));
    s.avoid = [...new Set([...(s.avoid || []), ...added])];
    const conflicts = (id?: string) =>
      id && byId.get(id)?.allergens.some((a: string) => added.includes(a));
    const removed = s.cart
      .filter((i) => conflicts(i.dish_id))
      .map((i) => byId.get(i.dish_id)!.name);
    if (removed.length) {
      s.cart = s.cart.filter((i) => !conflicts(i.dish_id));
      reset(s);
    }
    if (added.length) {
      delete s.pending;
      delete s.context.resume;
      if (
        conflicts(s.context.pick) ||
        s.context.also?.some((i) => conflicts(i.dish_id))
      ) {
        delete s.context.pick;
        delete s.context.also;
      }
      if (s.context.shown?.some((d) => conflicts(d.id))) delete s.context.shown;
    }
    return { added, removed };
  });
}
type SearchFilters = {
  together?: string[];
  query?: string;
  restaurant_id?: string;
  cuisine?: string;
  min_rating?: number;
  max_price?: number;
  max_eta?: number;
  min_spice?: number;
  max_spice?: number;
  exclude?: string[];
  veg?: boolean;
  non_veg?: boolean;
  jain?: boolean;
  per_restaurant?: number;
  limit?: number;
};
export function search(s: AccountState, a: SearchFilters, menu = false) {
  const p = eater(s);
  const queryWords: string[] = a.query?.toLowerCase().split(/\s+/) || [];
  const named = (d: Dish) =>
    queryWords.every((w) => d.name.toLowerCase().includes(w));
  if (menu)
    check(
      a.restaurant_id && restaurant(a.restaurant_id)?.city === p.city,
      "Restaurant unavailable in your city",
    );
  let results: (Restaurant & { dishes: (Dish & { eta_minutes: number })[] })[] =
    [];
  for (const r of restaurants) {
    if (
      r.city !== p.city ||
      (!menu && !r.is_open) ||
      (a.restaurant_id && a.restaurant_id !== r.id) ||
      r.rating < (a.min_rating || 0) ||
      (a.cuisine && !r.cuisine.toLowerCase().includes(a.cuisine.toLowerCase()))
    )
      continue;
    const t = travel(p, r);
    let list = dishes
      .filter(
        (d) =>
          d.restaurant_id === r.id &&
          allowed(d, p) &&
          (!a.veg || d.veg_type === "veg") &&
          (!a.non_veg || d.veg_type === "nonveg") &&
          (!a.jain || d.jain_friendly) &&
          !a.exclude?.some((x: string) => d.allergens.includes(x)) &&
          d.price <= (a.max_price ?? (menu ? Infinity : p.budget)) &&
          d.prep_minutes + t <= (a.max_eta ?? Infinity) &&
          d.spice_level >= (a.min_spice ?? 0) &&
          d.spice_level <= (a.max_spice ?? 5) &&
          queryWords.every((w) =>
            (r.name + " " + r.cuisine + " " + d.name).toLowerCase().includes(w),
          ),
      )
      .map((d) => ({ ...d, eta_minutes: t + d.prep_minutes }))
      .sort((x, y) => y.rating - x.rating || x.eta_minutes - y.eta_minutes);
    if (a.together) {
      const matches: typeof list = [];
      for (const query of a.together) {
        const words = query.toLowerCase().split(/\s+/);
        const best = list
          .filter(
            (d) =>
              words.every((w) => d.name.toLowerCase().includes(w)) &&
              !matches.includes(d),
          )
          .sort((a, b) => a.price - b.price)[0];
        if (!best) break;
        matches.push(best);
      }
      if (matches.length !== a.together.length) continue;
      list = matches;
    }
    if (list.length || menu) results.push({ ...r, dishes: list });
  }
  // A dish actually called "masala dosa" beats any dish sold at a Dosa House.
  if (queryWords.length && results.some((r) => r.dishes.some(named)))
    results = results
      .map((r) => ({ ...r, dishes: r.dishes.filter(named) }))
      .filter((r) => r.dishes.length || menu);
  if (!menu)
    results = results.map((r) => ({
      ...r,
      dishes: r.dishes.slice(0, a.together?.length ?? a.per_restaurant ?? 3),
    }));
  return menu
    ? { restaurant: results[0] }
    : {
        restaurants: results
          .sort((x, y) => y.rating - x.rating)
          .slice(0, a.limit ?? 10),
      };
}
export function cart(s: AccountState) {
  const items = s.cart.map((i) => {
    const d = byId.get(i.dish_id),
      r = d && restaurant(d.restaurant_id);
    check(
      d && r?.city === s.profile.city && r.is_open,
      "Restaurant closed or unavailable",
    );
    check(
      allowed(d, eater(s)),
      "Dish conflicts with dietary or allergen restrictions",
    );
    return {
      ...d,
      quantity: i.quantity,
      restaurant: r.name,
      eta_minutes: d.prep_minutes + travel(s.profile, r),
    };
  });
  return {
    items,
    total: items.reduce((n: number, i: any) => n + i.quantity * i.price, 0),
    eta_minutes: Math.max(0, ...items.map((i) => i.eta_minutes)),
    revision: s.revision,
  };
}
export function reset(s: AccountState) {
  s.revision++;
  delete s.pending;
}
export function status(o: any, now = Date.now()) {
  const age = now - o.placed_at;
  return o.cancelled_at
    ? "CANCELLED"
    : age >= o.duration
      ? "DELIVERED"
      : age >= o.duration * 0.65
        ? "OUT_FOR_DELIVERY"
        : age >= o.duration * 0.25
          ? "PREPARING"
          : age >= o.duration * 0.1
            ? "ACCEPTED"
            : "PLACED";
}
export const show = (o: any) => ({ ...o, status: status(o) });
const id = z.string().min(1).max(100),
  qty = z.number().int().min(1).max(100);
const filters = {
  max_price: z.number().positive().optional(),
  max_eta: z.number().positive().optional(),
  veg: z.boolean().optional(),
  non_veg: z.boolean().optional(),
  jain: z.boolean().optional(),
  exclude: allergies.optional(),
  min_spice: z.number().min(0).max(5).optional(),
  max_spice: z.number().min(0).max(5).optional(),
  query: z.string().max(100).optional(),
};
export const specs: Record<string, [string, z.ZodRawShape, z.ZodRawShape]> = {
  search_restaurants: [
    "Search open local restaurants. Price is per dish in INR, ETA in minutes. Includes matching dishes. Set together to a list of dish names to find restaurants selling the entire combination.",
    {
      ...filters,
      together: z.array(id).min(2).max(8).optional(),
      cuisine: id.optional(),
      min_rating: z.number().min(0).max(5).optional(),
      limit: qty.optional(),
      per_restaurant: z.number().int().min(1).max(25).optional(),
    },
    {
      restaurants: z.array(
        z
          .object({
            id,
            name: id,
            dishes: z.array(
              z
                .object({
                  id,
                  name: id,
                  price: z.number(),
                  eta_minutes: z.number(),
                })
                .passthrough(),
            ),
          })
          .passthrough(),
      ),
    },
  ],
  get_menu: [
    "Read eligible menu by restaurant_id.",
    { restaurant_id: id, ...filters },
    {
      restaurant: z
        .object({
          id,
          dishes: z.array(
            z.object({ id, name: id, price: z.number() }).passthrough(),
          ),
        })
        .passthrough(),
    },
  ],
  add_to_cart: [
    "Add quantity of a dish to this cart.",
    { dish_id: id, quantity: qty.default(1) },
    {},
  ],
  update_cart: [
    "Set final quantities of one or more dishes atomically. Omitted dishes stay in cart. Zero removes. Pass the current cart revision. check_only validates and quotes without changing anything.",
    {
      items: z
        .array(
          z.object({ dish_id: id, quantity: z.number().int().min(0).max(100) }),
        )
        .min(1)
        .max(25),
      revision: z.number().int().nonnegative(),
      check_only: z.boolean().optional(),
    },
    {},
  ],
  edit_cart: [
    "Set quantity (0 removes) or atomically replace with replacement_id.",
    {
      dish_id: id,
      quantity: z.number().int().min(0).max(100),
      replacement_id: id.optional(),
    },
    {},
  ],
  view_cart: ["Read current cart.", {}, {}],
  preview_order: [
    "Show the customer the exact total and ask permission. Expires after 5 minutes.",
    {},
    {
      confirmation_id: id,
      expires_at: z.number(),
      requires_extra_approval: z.boolean(),
    },
  ],
  place_order: [
    "Only after explicit approval. Over INR 2000 ask again after the first call and pass extra_confirmed on the second.",
    { confirmation_id: id, extra_confirmed: z.boolean().optional() },
    {
      order_id: id.optional(),
      requires_extra_approval: z.boolean().optional(),
      status: id.optional(),
      total: z.number(),
    },
  ],
  track_order: [
    "Track your order by order_id.",
    { order_id: id },
    { order_id: id, status: id },
  ],
  cancel_order: [
    "Cancel before preparation begins.",
    { order_id: id },
    { order_id: id, status: id },
  ],
};
for (const k of [
  "update_cart",
  "add_to_cart",
  "edit_cart",
  "view_cart",
  "preview_order",
])
  Object.assign(specs[k][2], {
    items: z.array(
      z
        .object({ id, name: id, quantity: qty, price: z.number() })
        .passthrough(),
    ),
    total: z.number(),
    revision: z.number(),
    eta_minutes: z.number(),
  });
const orderFields = {
  items: z.array(
    z.object({ id, name: id, price: z.number(), quantity: qty }).passthrough(),
  ),
  total: z.number(),
  placed_at: z.number(),
  duration: z.number(),
  address: addressSchema,
  confirmation_id: id,
  revision: z.number(),
  eta_minutes: z.number(),
  cancelled_at: z.number().optional(),
};
for (const key of ["track_order", "cancel_order"])
  Object.assign(specs[key][2], orderFields);
Object.assign(specs.place_order[2], z.object(orderFields).partial().shape, {
  message: z.string().optional(),
});
function checkRequest(s: AccountState, c: ReturnType<typeof cart>) {
  check(
    c.total <= (s.context.limit ?? s.profile.budget),
    "Above your current request limit. Start a new search to change it.",
  );
  check(
    c.items.every(
      (d: any) =>
        !s.context.exclude?.some((x: string) => d.allergens.includes(x)) &&
        (!s.context.veg || d.veg_type === "veg") &&
        (!s.context.jain || d.jain_friendly) &&
        (!s.context.max_eta || d.eta_minutes <= s.context.max_eta),
    ),
    "Cart conflicts with your current request.",
  );
}
export async function run(
  token: string,
  name: string,
  args: any,
): Promise<any> {
  if (!Object.hasOwn(specs, name)) throw new Problem("Unknown tool");
  const a: any = z.object(specs[name][1]).strict().parse(args);
  const execute = (s: AccountState) => {
    if (name === "search_restaurants" || name === "get_menu")
      return search(s, a, name === "get_menu");
    if (name === "view_cart") return cart(s);
    if (name === "update_cart") {
      check(
        a.revision === s.revision,
        "Cart changed. Review the current cart again.",
      );
      const lines = new Map(s.cart.map((i) => [i.dish_id, i.quantity]));
      const changed = new Set<string>();
      for (const { dish_id, quantity } of a.items) {
        check(
          byId.has(dish_id) && !changed.has(dish_id),
          "Unknown or duplicate dish",
        );
        changed.add(dish_id);
        if (quantity) lines.set(dish_id, quantity);
        else check(lines.delete(dish_id), "Item missing");
      }
      const next = {
        ...s,
        cart: Array.from(lines, ([dish_id, quantity]) => ({
          dish_id,
          quantity,
        })),
      };
      const c = cart(next);
      const groups = new Map<string, number>();
      for (const d of c.items)
        groups.set(
          d.restaurant,
          (groups.get(d.restaurant) ?? 0) + d.price * d.quantity,
        );
      const limit = Math.min(s.profile.budget, s.context.limit ?? Infinity);
      const issues = [];
      if (new Set(c.items.map((i) => i.restaurant_id)).size > 1)
        issues.push(
          "Each order must come from one restaurant (" +
            Array.from(groups, ([name, total]) => name + " ₹" + total).join(
              ", ",
            ) +
            ").",
        );
      if (c.total > limit)
        issues.push(
          "That’s ₹" + (c.total - limit) + " over your ₹" + limit + " limit.",
        );
      check(
        !issues.length,
        "The combined total is ₹" +
          c.total +
          ". " +
          issues.join(" ") +
          " Your cart is unchanged.",
      );
      checkRequest(s, c);
      if (!a.check_only) {
        s.cart = next.cart;
        reset(s);
        c.revision = s.revision;
      }
      return c;
    }
    if (name === "add_to_cart" || name === "edit_cart") {
      const line = s.cart.find((i) => i.dish_id === a.dish_id);
      if (name === "edit_cart") {
        check(line, "Item missing");
        s.cart = s.cart.filter((i) => i !== line);
      }
      if (a.quantity) {
        const dish_id = a.replacement_id || a.dish_id;
        check(byId.has(dish_id), "Dish not found");
        check(
          s.cart.every(
            (i) =>
              byId.get(i.dish_id)!.restaurant_id ===
              byId.get(dish_id)!.restaurant_id,
          ),
          "Choose dishes from one restaurant per order",
        );
        const old = s.cart.find((i) => i.dish_id === dish_id);
        if (old) old.quantity = qty.parse(old.quantity + a.quantity);
        else s.cart.push({ dish_id, quantity: a.quantity });
      }
      reset(s);
      const c = cart(s);
      if (a.quantity) {
        checkRequest(s, c);
      }
      check(
        c.total <= s.profile.budget,
        "Above your ₹" +
          s.profile.budget +
          " budget. Review your profile limit first." +
          (c.total > 2000
            ? " Orders above ₹2,000 also require a second approval."
            : ""),
      );
      return c;
    }
    if (name === "preview_order") {
      const c = cart(s);
      checkRequest(s, c);
      check(c.items.length, "Cart is empty");
      s.pending = {
        ...c,
        confirmation_id: uid(),
        expires_at: Date.now() + 300000,
        requires_extra_approval: c.total > 2000,
      };
      return s.pending;
    }
    if (name === "place_order") {
      const prior = s.orders.find(
        (v) => v.confirmation_id === a.confirmation_id,
      );
      if (prior) return show(prior);
      const p = s.pending,
        c = cart(s);
      checkRequest(s, c);
      check(
        p &&
          p.confirmation_id === a.confirmation_id &&
          p.expires_at > Date.now() &&
          p.revision === s.revision &&
          c.total === p.total &&
          c.total <= s.profile.budget &&
          JSON.stringify(c.items) === JSON.stringify(p.items),
        "Invalid, changed or expired preview. Preview again.",
      );
      if (c.total > 2000 && (!p.second || !a.extra_confirmed)) {
        p.second = true;
        return {
          requires_extra_approval: true,
          total: c.total,
          message: "Ask again for explicit high-value approval.",
        };
      }
      const o = {
        ...c,
        order_id: uid(),
        confirmation_id: a.confirmation_id,
        placed_at: Date.now(),
        address: s.profile.address || s.profile.city,
        duration: 120000,
      };
      s.orders.unshift(o);
      s.cart = [];
      s.context = {};
      reset(s);
      return show(o);
    }
    const o = s.orders.find((i) => i.order_id === a.order_id);
    check(o, "Order not found");
    if (name === "cancel_order") {
      check(
        ["PLACED", "ACCEPTED"].includes(status(o)),
        "Cancellation unavailable after preparation begins",
      );
      o.cancelled_at = Date.now();
    }
    return show(o);
  };
  return [
    "track_order",
    "view_cart",
    "search_restaurants",
    "get_menu",
  ].includes(name) ||
    (name === "update_cart" && a.check_only)
    ? execute((await account(token)).state)
    : change(token, execute);
}
