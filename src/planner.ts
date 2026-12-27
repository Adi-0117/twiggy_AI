import { dishById } from "./commerce.ts";
import * as lang from "./language.ts";
import type { AccountState } from "./domain.ts";
// Parsed fields for the offline workflow.
// The dishes on screen, in the order the user sees them.
export const shown = (s: AccountState): any[] =>
  (s.context.shown || []).map((d: any) => ({ ...dishById(d.id), ...d }));
export function filtersFrom(text: string, avoids: string[]) {
  const r = lang.readRequest(text);
  const { place, dish, unsold } = r;
  return {
    quantity: r.quantity || 1,
    place,
    dish,
    unsold,
    without: r.without,
    noSweets: r.noSweets,
    guessedCuisine: !r.cuisine,
    best: r.best,
    filters: {
      query: [place, dish].filter(Boolean).join(" ") || undefined,
      cuisine: r.cuisine,
      max_price: r.max_price,
      max_eta: r.max_eta,
      min_spice: r.spicy ? 4 : undefined,
      max_spice: r.mild ? 2 : undefined,
      veg: r.veg || undefined,
      non_veg: r.wantsMeat || undefined,
      jain: r.jain || undefined,
      exclude: avoids,
    } as any,
  };
}
