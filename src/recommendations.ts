import { allDishes, restaurants } from "./commerce.ts";
import type { Dish, ConversationContext, UserProfile } from "./domain.ts";

export function cuisineFor(query?: string) {
  if (!query) return;
  const categories = new Set(
    allDishes
      .filter((d) =>
        query.split(" ").every((w) => d.name.toLowerCase().includes(w)),
      )
      .map((d) => restaurants.find((r) => r.id === d.restaurant_id)?.cuisine),
  );
  return categories.size === 1 ? [...categories][0] : undefined;
}

export function explain(
  d: Dish & { eta_minutes: number },
  quantity: number,
  limit: number,
  filters: ConversationContext,
  profile: UserProfile,
) {
  const reasons: string[] = [];
  if (filters.jain || profile.diet === "jain") reasons.push("Jain-friendly");
  else if (filters.veg || profile.diet === "veg") reasons.push("Vegetarian");
  if (filters.min_spice || filters.max_spice)
    reasons.push("spice " + d.spice_level + "/5");
  if (filters.max_eta)
    reasons.push(d.eta_minutes + " min within " + filters.max_eta + " min");
  const excluded = [
    ...new Set([...profile.allergens, ...(filters.exclude || [])]),
  ];
  if (excluded.length)
    reasons.push("no listed " + excluded.join(", ").replaceAll("_", " "));
  const amount = quantity * d.price;
  reasons.push(
    (quantity > 1 ? quantity + " portions for " : "") +
      "₹" +
      amount +
      " of ₹" +
      limit,
  );
  return reasons.join(" · ");
}
