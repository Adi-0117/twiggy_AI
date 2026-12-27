import { allDishes, baseDishes, restaurants } from "./commerce.ts";

// Pure text rules for English and Hinglish. Nothing here reads or writes state.
// Rules decide anything that spends money or cancels an order. The model only
// helps with wording these rules do not recognise.

const NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
};
const NUMBER = "(\\d+|" + Object.keys(NUMBERS).join("|") + ")";
const toNumber = (v: string) => NUMBERS[v] ?? Number(v);
const words = (v: string) => new Set(v.split(" "));

export const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/(\d),(?=\d{2,3}\b)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
export const tokens = (n: string) =>
  n
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim()
    .split(" ");

// Every word must be a known approval word. "Yes but make it two", "is it
// okay?" and "yes, no onions" all contain something else, so none of them pass.
const YES = words(
  "yes yeah yep yup ya ok okay sure confirm confirmed proceed approve approved place haan han ha haanji ji theek thik absolutely definitely",
);
const YES_FILLER = words(
  "please pls the this my order it now go ahead do kar karo dijiye do de hai and that's i bhai of course again",
);
export function approves(n: string) {
  if (n.includes("?")) return false;
  const t = tokens(n);
  return (
    t.every((w) => YES.has(w) || YES_FILLER.has(w)) &&
    (t.some((w) => YES.has(w)) ||
      /\bgo ahead\b|\bdo it\b|\bkar do\b|\border (?:it|this|now)\b/.test(n))
  );
}
const NO = words(
  "no nope nah nahi nahin stop wait cancel nevermind don't dont not never hold",
);
const NO_FILLER = words(
  "thanks thank you please pls it the my this that order preview on now yet moment bhai mat karo kar do mind place a for want to chahiye ji i just hmm um uh oh actually sorry",
);
export function declines(n: string) {
  if (n.includes("?")) return false;
  const t = tokens(n);
  return (
    t.every((w) => NO.has(w) || NO_FILLER.has(w)) && t.some((w) => NO.has(w))
  );
}

export type Action =
  | "preview"
  | "add_pick"
  | "track"
  | "cancel"
  | "ask_cancel"
  | "usual"
  | "greeting"
  | "question"
  | "edit"
  | "swap"
  | "remove";
// Clear requests that need no model call. Null means the wording is open.
export function recognise(
  n: string,
  { cart, pick }: { cart: boolean; pick: boolean },
): Action | null {
  if (
    /^(?:please )?(?:preview|check ?out|place (?:my |the |an )?order|order now|review(?: my)?(?: order)?)(?: please)?$/.test(
      n,
    )
  )
    return "preview";
  if (
    /^(?:please )?(?:add (?:it|that|this)(?: one)?(?: to (?:my |the )?cart)?|the first one|that one)(?: please)?$/.test(
      n,
    )
  )
    return "add_pick";
  if (/\bcancel\b/.test(n) && !/\b(?:don't|dont|do not|not)\b/.test(n)) {
    if (/\b(?:can|could|may) i\b|\bhow\b/.test(n) || /^cancel$/.test(n))
      return "ask_cancel";
    if (/\border\b|\bcancel it\b/.test(n)) return "cancel";
  }
  if (
    /\btrack\b|\border (?:status|update|kahan|kaha|kab)\b|\b(?:where|when|status|kahan|kaha|kab)\b.*\b(?:my|the|mera|meri|mere) (?:last |latest )?(?:order|food|delivery)\b/.test(
      n,
    )
  )
    return "track";
  if (
    /\busual\b|\blast order\b|\byesterday\b|\bsame as (?:last|before)\b/.test(n)
  )
    return "usual";
  // Too vague to accept a suggestion, whatever was offered before.
  if (
    /^(?:hi|hello|hey|namaste|(?:something|anything) (?:nice|good|tasty)|anything|i am hungry|i'm hungry)$/.test(
      n,
    ) ||
    (n === "make it two" && !cart && !pick)
  )
    return "greeting";
  if (
    (cart || pick) &&
    n.includes("?") &&
    /^(?:is|are|does|do|will|has|have) (?:it|this|that|the|they|these)\b|\bcontains?\b/.test(
      n,
    )
  )
    return "question";
  if (editQuantity(n) && (cart || pick)) return "edit";
  if (!cart) return null;
  if (/\b(?:remove|delete|take out|hata do|hatao|clear|empty)\b/.test(n))
    return "remove";
  if (
    /\b(?:swap|replace|exchange)\b|\bless spicy\b|\bmilder\b|\bkam teekha\b/.test(
      n,
    )
  )
    return "swap";
  return null;
}
export function editQuantity(n: string) {
  const set = n.match(
    new RegExp(
      "\\b(?:make|change|set|update) (?:it|that|this|them|(?:the )?quantity|the [a-z ]+?) (?:to |as )?" +
        NUMBER +
        "\\b(?! ?(?:min|rs|rupee))",
    ),
  );
  if (set) return { quantity: toNumber(set[1]) };
  const more = n.match(
    new RegExp("^(?:add )?" + NUMBER + " more\\b|^ek aur\\b"),
  );
  return more ? { more: more[1] ? toNumber(more[1]) : 1 } : null;
}

const ALLERGEN_WORDS: [string, string][] = [
  ["\\beggless\\b", " no @egg "],
  ["\\bvegan\\b", " vegan no @dairy and @egg "],
  ["\\b(?:peanuts?|ground ?nuts?|moongfali|mungfali)\\b", "@peanut"],
  [
    "\\b(?:tree[ -]?nuts?|cashews?|almonds?|pistachios?|walnuts?|kaju|badam)\\b",
    "@tree_nut",
  ],
  ["\\bnuts?\\b", "@peanut and @tree_nut"],
  ["\\b(?:dairy|milk|lactose|cheese|doodh)\\b", "@dairy"],
  ["\\b(?:gluten|wheat|maida)\\b", "@gluten"],
  ["\\bsoya?\\b", "@soy"],
  ["\\b(?:eggs?|anda)\\b", "@egg"],
  ["\\b(?:shellfish|prawns?|shrimps?|crabs?)\\b", "@shellfish"],
];
const LIST =
  "@\\w+(?:(?:\\s*[,/&+]\\s*(?:(?:and|or|nor|aur|ya)\\s+)?|\\s+(?:and|or|nor|aur|ya)\\s+)(?:(?:no|any|to)\\s+)?@\\w+)*";
const AVOID = [
  new RegExp(
    "(?<!\\bnot )(?<!n't )\\b(?:no|without|avoid(?:ing)?|allergic to|allerg(?:y|ies) to|allergies:?|intolerant to|free (?:of|from)|exclud(?:e|ing)|skip|bina|(?:can't|cannot|don't|dont|do not) (?:eat|have|want|like))\\s+(?:any\\s+|the\\s+)?(" +
      LIST +
      ")",
    "g",
  ),
  new RegExp(
    "(" +
      LIST +
      ")[ -]*(?:bilkul )?(?:free|allerg(?:y|ies|ic)|intoleran\\w+|nahi|nahin|mat)\\b",
    "g",
  ),
];
const tagAllergens = (n: string) =>
  ALLERGEN_WORDS.reduce(
    (s, [from, to]) => s.replace(new RegExp("(?<!@)" + from, "g"), to),
    n,
  );
const tags = (s: string) => [...s.matchAll(/@(\w+)/g)].map((m) => m[1]);
export const mentionedAllergens = (n: string) => [
  ...new Set(tags(tagAllergens(n))),
];
// Returns what to avoid and the text without those phrases, so that
// "dessert, no eggs" is never read as a request for egg dishes.
function splitAvoided(n: string) {
  const tagged = tagAllergens(n),
    found = new Set<string>();
  let rest = n;
  for (const pattern of AVOID)
    for (const m of tagged.matchAll(pattern))
      for (const a of tags(m[1])) found.add(a);
  if (found.size)
    for (const [from, to] of ALLERGEN_WORDS)
      if (tags(to).some((a) => found.has(a)))
        rest = rest.replace(new RegExp(from, "g"), " ");
  return { avoid: [...found], rest };
}
export const avoided = (n: string) => splitAvoided(n).avoid;

const stem = (w: string) => (w.length > 3 ? w.replace(/s$/, "") : w);
const names = baseDishes.map((d) => new Set(tokens(d).map(stem)));
// Longest run of words that all belong to one catalogue dish.
export function dishIn(text: string) {
  const t = tokens(text).map(stem);
  let best: string[] = [];
  for (let i = 0; i < t.length; i++)
    for (let j = i + 1; j <= t.length; j++) {
      const run = t.slice(i, j);
      if (!names.some((d) => run.every((w) => d.has(w)))) break;
      if (run.length > best.length && run.join() !== "veg") best = run;
    }
  return best.join(" ") || undefined;
}
// One catalogue dish with this name, to explain why it was filtered out.
export const sampleDish = (dish: string) =>
  allDishes.find((d) =>
    dish.split(" ").every((w) => d.name.toLowerCase().includes(w)),
  );
// Dishes people ask for that this catalogue does not sell.
const UNSOLD =
  /\b(pizza|pasta|burger|sandwich|momo|sushi|shawarma|kebab|taco|ramen|soup|ice cream|samosa)s?\b/;
const FILLER = words(
  "any anything something food meal dish item option spicy mild light healthy veg vegetarian non jain vegan lunch dinner breakfast snack good nice tasty best cheap quick fast hot new the a an for and or with",
);
export function findRestaurant(n: string) {
  return restaurants.find((r) =>
    new RegExp("\\b" + r.name.toLowerCase() + "(?!\\d)").test(n),
  );
}
// Turns a model's free-text query into words the catalogue can match.
export function cleanQuery(query: string | undefined) {
  if (!query) return {};
  const q = normalise(query),
    place = findRestaurant(q),
    dish = dishIn(q);
  if (place) return { place: place.name };
  if (dish) return { dish };
  const left = tokens(q).filter((w) => !FILLER.has(stem(w)));
  return left.length ? { unsold: left.join(" ") } : {};
}

const cuisines = [...new Set(restaurants.map((r) => r.cuisine as string))];
export function readRequest(text: string) {
  const full = normalise(text);
  const { avoid, rest } = splitAvoided(full);
  const place =
    findRestaurant(rest)?.name ||
    rest.match(/\bfrom ((?:[a-z']+ ){1,3}\d+)\b/)?.[1];
  let n = place ? rest.replace(place.toLowerCase(), " ") : rest;

  // Times are removed before prices are read: "under 30 minutes" is not ₹30.
  let max_eta: number | undefined;
  n = n
    .replace(/\bhalf an hour\b/g, "30 min")
    .replace(/\b(?:an|one|1) hour\b/g, "60 min")
    .replace(
      /(?:\b(?:in|within|under|below|less than|max|maximum|up ?to|by|about|around) )*\b(\d+) ?-?(?:mins?|minutes?)\b/g,
      (_, m) => {
        max_eta = Number(m);
        return " ";
      },
    );
  const money =
    n.match(
      /(?:\b(?:under|below|budget(?: of| is)?|within|less than|up ?to|max(?:imum)?|at most|cheaper than|rs\.?|inr)|₹) ?(?:₹|rs\.?|inr)? ?(\d{2,})\b/,
    ) ||
    n.match(
      /\b(\d{2,}) ?(?:rupees?|rs|bucks|inr|\/-|ke andar|se kam|tak)(?!\w)/,
    );
  const max_price =
    money && Number(money[1]) >= 20 ? Number(money[1]) : undefined;
  if (max_price) n = n.replace(money![0], " ");

  const notVeg =
    /\bnon[ -]?veg(?:etarian)?\b|\bnot (?:a |an )?(?:pure )?veg(?:etarian|gie)?\b/g;
  const saysNotVeg = notVeg.test(n),
    wantsMeat = /\bnon[ -]?veg/.test(n);
  n = n.replace(notVeg, " ");
  const wanted = n.replace(
    /\b(?:not|instead of|other than|except|tired of) (?:a |the )?\w+/g,
    " ",
  );
  const dish = dishIn(wanted);
  const mild =
    /\bnot (?:too |very |that |so )?spicy\b|\bless spicy\b|\bmilder\b|\bno spice\b|\bmild\b|\bkam (?:teekha|tikha|mirch)\b/.test(
      n,
    );

  let quantity: number | undefined;
  const t = tokens(n);
  for (let i = 0; i < t.length && !quantity; i++) {
    if (!new RegExp("^" + NUMBER + "$").test(t[i])) continue;
    // Hindi "do" is also an English verb, so the dish must follow it directly.
    const next = t.slice(i + 1, i + (t[i] === "do" ? 2 : 5));
    if (/^(?:plate|portion|serving)s?$/.test(next[0]) || dishIn(next.join(" ")))
      quantity = toNumber(t[i]);
  }
  const people = n.match(new RegExp("\\bfor " + NUMBER + "\\b"));
  if (!quantity && people && people[1] !== "do" && toNumber(people[1]) <= 20)
    quantity = toNumber(people[1]);

  return {
    avoid,
    place,
    dish,
    unsold: dish ? undefined : wanted.match(UNSOLD)?.[1],
    max_eta,
    max_price,
    quantity: quantity && quantity <= 100 ? quantity : undefined,
    veg: /\b(?:veg|veggie|vegetarian)\b/.test(n) || /\bvegan\b/.test(full),
    saysNotVeg,
    wantsMeat,
    jain: /\bjain\b/.test(n),
    mild,
    spicy: !mild && /\bspicy\b|\bteekha\b|\btikha\b/.test(n),
    cuisine:
      cuisines.find((c) => n.includes(c.toLowerCase())) ||
      (/\bdesserts?\b|\bmeetha\b|\bsweet dish/.test(n)
        ? "Desserts"
        : /\blight\b|\bhealthy\b/.test(n)
          ? "Healthy"
          : undefined),
  };
}

// Adding to the cart needs an instruction, not just the word "order".
export function orderWords(n: string) {
  if (
    /\b(?:do not|don't|dont|never|mat|only show|just show|before i|my order|in order)\b/.test(
      n,
    ) ||
    /\b(?:what|which|where|how|can i|could i|should i|do i)\b.*\border\b/.test(
      n,
    )
  )
    return "no";
  return /\border\b|\bmangwa|\bmanga do\b|\badd\b|\bbuy\b/.test(n)
    ? "yes"
    : "unclear";
}
export function bareAmount(n: string) {
  const m = n.match(/\d{2,6}/g);
  return m?.length === 1 ? Number(m[0]) : undefined;
}
