import type { AccountState, CartLine } from "./domain.ts";
import * as lang from "./language.ts";

// Validate an unqualified request for the whole list independently of model
// output. Subsets, exceptions and per-item quantities require interpretation.
export function entireList(n: string) {
  return /^(?:(?:no|actually|yes|ok|please|okay)[, ]+)*(?:(?:order|add|take|get me|i want|i'll take|i'll have) )?(?:all(?: of)?(?: the)?(?: these| those| them| options| dishes| items| three| 3)*|everything|one of each|them all|both(?: of them)?|them)(?: (?:you|u) (?:just )?(?:showed|suggested|listed|recommended)(?: me)?)?(?: to (?:my |the )?cart)?(?: please)?$/.test(
    n,
  );
}
export function wholeList(s: AccountState, n: string): CartLine[] | undefined {
  if (!entireList(n)) return;
  const cards = s.context.shown ?? [];
  if (
    !cards.length ||
    (/\bboth\b/.test(n) && cards.length !== 2) ||
    (/\b(three|3)\b/.test(n) && cards.length !== 3)
  )
    return [];
  return cards.map(({ id }) => ({
    dish_id: id,
    quantity:
      s.cart.find((i) => i.dish_id === id)?.quantity ??
      s.context.also?.find((i) => i.dish_id === id)?.quantity ??
      (s.context.pick === id ? s.context.quantity : undefined) ??
      1,
  }));
}
export function canChangeCart(n: string, s: AccountState) {
  if (
    n.includes("?") ||
    /\b(?:don't|do not|never|if|hypothetically|suppose|just show|only show|what would|can i|should i|could i|not yet|without ordering)\b/.test(
      n,
    )
  )
    return false;
  return !!(
    entireList(n) ||
    lang.choiceIn(n) !== undefined ||
    lang.editQuantity(n) ||
    /^(?:i(?:'ll| will) (?:have|take) )?(?:one|two|three|four|\d+) (?:of |each of )?(?:the )?(?:first|second|third|last)\b/.test(
      n,
    ) ||
    /\b(?:order|add|take out|drop|remove|delete|clear|empty|swap|replace|change|make|set|update|put|i'll take|i'll have|get me|give me|mangwa|daal do|kar do|manga do)\b/.test(
      n,
    ) ||
    (s.context.pick && lang.approves(n))
  );
}
