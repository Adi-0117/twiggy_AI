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

// Common spellings of catalogue words, so typing slips work without a model.
const SPELLINGS: [RegExp, string][] = [
  [/\b(?:briy?ani|biriy?ani|biryanni|biriyani|bryani)(s?)\b/g, "biryani$1"],
  [/\b(?:chiken|chikken|chickn|chikn|chcken)\b/g, "chicken"],
  [/\b(?:panner|paner|panneer)\b/g, "paneer"],
  [/\b(?:dossa|dhosa|dosai)(s?)\b/g, "dosa$1"],
  [/\b(?:noodels|nudles|noddles)\b/g, "noodles"],
  [/\bidl(?:y|ys|ies|li)\b/g, "idli"],
  [/\bmakhni\b/g, "makhani"],
];
export const normalise = (text: string) =>
  SPELLINGS.reduce((s, [from, to]) => s.replace(from, to), text.toLowerCase())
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
    /^(?:(?:please|ok|okay|sure|fine|yes|haan|chalega)[, ]+)*(?:add (?:it|that|this|them|both|all)(?: one)?(?: to (?:my |the )?cart)?|that one|order (?:it|that)|i'll (?:take|have) (?:it|that)|(?:daal|dal) do|chalega)(?: please)?$/.test(
      n,
    )
  )
    return "add_pick";
  if (/\b(?:scrap|call off|abort) (?:the |my )?order\b/.test(n))
    return "ask_cancel";
  if (/\bcancel\b/.test(n) && !/\b(?:don't|dont|do not|not|never)\b/.test(n)) {
    if (
      /^(?:please )?cancel (?:it|(?:(?:the|my) )?(?:last |latest )?order)(?: please| now)?$/.test(
        n,
      )
    )
      return "cancel";
    if (!/^cancel preview$/.test(n)) return "ask_cancel";
  }
  if (
    /\btrack\b|\border (?:status|update|kahan|kaha|kab)\b|\b(?:where|when|status|kahan|kaha|kab)\b.*\b(?:my|the|mera|meri|mere) (?:last |latest )?(?:order|food|delivery)\b/.test(
      n,
    )
  )
    return "track";
  if (
    /\busual\b|\blast order\b|\byesterday\b|\bsame as (?:last|before)\b|\b(?:order|get|have) (?:it|that|the same(?: thing)?) again\b|\brepeat (?:my |the |that )?order\b/.test(
      n,
    )
  )
    return "usual";
  // Too vague to accept a suggestion, whatever was offered before.
  if (
    /^(?:(?:hi|hello|hey|namaste|good (?:morning|afternoon|evening))(?: (?:genie|there))?|(?:something|anything) (?:nice|good|tasty)|anything|i am hungry|i'm hungry)$/.test(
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
  if (
    /\b(?:remove|delete|take out|drop|(?:skip|leave out) the|get rid of|hata do|hatao|clear|empty)\b/.test(
      n,
    )
  )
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
  if (/\bmake (?:it|that) for (?:both|the two|two) of us\b/.test(n))
    return { quantity: 2 };
  const heads = n.match(
    new RegExp("\\b(?:we're|we are|there are|there're) " + NUMBER + "\\b"),
  );
  if (heads) return { quantity: toNumber(heads[1]) };
  const more = n.match(
    new RegExp("^(?:add )?" + NUMBER + " more\\b|^ek aur\\b"),
  );
  return more ? { more: more[1] ? toNumber(more[1]) : 1 } : null;
}

// Requests that only make sense given what was just shown or said. They are
// tried after `recognise`, and only when no new dish or cuisine is named.
export type Change = "cheaper" | "faster" | "spicier" | "milder" | "different";
export type Best =
  "cheapest" | "fastest" | "spiciest" | "mildest" | "top rated";
export function changeIn(n: string): Change | undefined {
  if (
    /\b(?:cheaper|less (?:expensive|pricey|costly)|sasta|saste|sasti)\b|\btoo (?:expensive|costly|pricey|much money)\b|\bmehe?nga\b/.test(
      n,
    )
  )
    return "cheaper";
  if (/\b(?:faster|quicker|sooner)\b|\btoo (?:slow|long)\b/.test(n))
    return "faster";
  if (/\b(?:spicier|more spicy|hotter|aur (?:teekha|tikha))\b/.test(n))
    return "spicier";
  if (/\b(?:milder|less spicy|too spicy|kam (?:teekha|tikha))\b/.test(n))
    return "milder";
  if (
    /\b(?:something|anything|what|show me|kuch) else\b|\bkuch (?:aur|alag)\b|\b(?:another|a different|something different|different one)\b|\bnot (?:that|this)(?: one)?$|\b(?:other|more) (?:options?|choices?|dishes)\b|\bany others?\b|^(?:next|more)$/.test(
      n,
    )
  )
    return "different";
}
export function bestIn(n: string): Best | undefined {
  if (
    /\b(?:cheapest|least expensive|lowest price|sabse sasta|cheap|(?:tight|low|small) budget|i'm broke)\b/.test(
      n,
    )
  )
    return "cheapest";
  if (/\b(?:fastest|quickest|soonest)\b/.test(n)) return "fastest";
  if (/\b(?:spiciest|hottest)\b/.test(n)) return "spiciest";
  if (/\b(?:mildest|least spicy)\b/.test(n)) return "mildest";
  if (/\b(?:best|highest|top)[ -]?rat(?:ed|ing)\b/.test(n)) return "top rated";
}
const POSITION: Record<string, number> = {
  first: 0,
  "1st": 0,
  second: 1,
  "2nd": 1,
  third: 2,
  "3rd": 2,
};
const LEAD =
  "^(?:(?:ok|okay|yes|yeah|sure|fine|no|actually|hmm|please)[, ]+)*(?:(?:i'll|i will|i|let's|lets|can i|give me|get me|get|add|pick|choose|order)(?: (?:take|have|want|like|prefer|go (?:with|for)|try|do))? )?";
const TAIL =
  "(?: (?:one|option|dish|wala))?(?: (?:too|also|please|pls|instead))*$";
// "The second one", "option 3", "the cheapest": an index into what is shown.
export function choiceIn(n: string): number | "last" | Best | undefined {
  const place = n.match(
    new RegExp(
      LEAD +
        "(?:the )?(first|1st|second|2nd|third|3rd|last|(?:option|number|no\\.?|#) ?(?:[1-9]|one|two|three))" +
        TAIL,
    ),
  )?.[1];
  if (place === "last") return "last";
  if (place)
    return POSITION[place] ?? toNumber(place.match(/[a-z]+$|\d$/)![0]) - 1;
  return new RegExp(LEAD + "the [a-z ]+?" + TAIL).test(n)
    ? bestIn(n)
    : undefined;
}
export type Topic =
  | "thanks"
  | "help"
  | "payment"
  | "coupon"
  | "address"
  | "custom"
  | "restart"
  | "cart"
  | "time"
  | "price"
  | "why"
  | "nutrition"
  | "advice"
  | "compare";
const TOPICS: [Topic, RegExp][] = [
  [
    "thanks",
    /^(?:ok(?:ay)? |great |cool |perfect )?(?:thanks?|thank you|thx|ty|dhanyavaad|shukriya)(?: (?:so much|a lot|genie|bhai|you))*$|^(?:bye|goodbye|good night)$/,
  ],
  [
    "help",
    /^(?:help|who are you|what are you|what can (?:you|i) do(?: here)?|what do you do|how does (?:this|it) work|are you (?:a )?(?:bot|human|real|an ai|ai))(?: me)?\??$/,
  ],
  [
    "restart",
    /^(?:please )?(?:start (?:over|again|fresh)|reset|begin again|forget (?:it|everything)(?: and start over)?)$/,
  ],
  [
    "payment",
    /\b(?:pay|payment|upi|gpay|paytm|credit card|debit card|cod|cash on delivery)\b/,
  ],
  [
    "coupon",
    /\b(?:coupons?|discounts?|promo(?: ?codes?)?|offers|vouchers?|bargain|haggle|(?:rupees?|rs|percent) off)\b|% off\b/,
  ],
  [
    "address",
    /\b(?:change|update|set) (?:my |the )?(?:delivery )?(?:address|location|city)\b|\b(?:deliver|send) (?:it |this |that )?to (?:my|the|another|a different)\b/,
  ],
  [
    "custom",
    /\b(?:no|without|extra|less|more) (?:onions?|garlic|salt|oil|sugar|ghee|sauce|chutney|coriander)\b/,
  ],
  [
    "cart",
    /\b(?:what(?:'s| is)?|show(?: me)?|see|view)(?: in)? (?:my |the )?cart\b|^(?:my )?cart$|\bwhat (?:have i|did i) (?:add|order)/,
  ],
  [
    "time",
    /\bhow (?:long|soon|fast|quick)\b|\b(?:when|what time) will\b|\bkitn[ai] (?:der|time)\b|\bhow many min/,
  ],
  [
    "price",
    /\bhow much\b|\bwhat(?:'s| is) (?:the )?(?:price|cost|total)\b|\bkitne (?:ka|ki|ke)\b|\bwhat does it cost\b/,
  ],
  ["why", /^(?:but )?why (?:this|that|it|did you|not)\b|^(?:but )?why\??$/],
  [
    "nutrition",
    /\b(?:calories?|kcal|protein|carbs?|fat|nutrition\w*|healthiest|macros)\b/,
  ],
  [
    "advice",
    /\bwhich\b.*\bwould you\b|\bwhich (?:one )?(?:should i|do you (?:recommend|suggest|like))\b/,
  ],
  [
    "compare",
    /\bcompare\b|\bdifference between\b|^(?:so )?which(?: one)?(?: of (?:these|them|those))?(?: is| should| would| do you)\b/,
  ],
];
export const topicIn = (n: string) => TOPICS.find(([, p]) => p.test(n))?.[0];
// Asking about an order that is already on its way.
export const asksProgress = (n: string) =>
  /\bwhere\b|\bhow (?:long|much longer|soon)\b|\bwhen\b|\bstatus\b|\bhas it\b|\bis it (?:here|ready|coming|on)\b|\bkahan?\b|\bkab\b|\bkitni der\b/.test(
    n,
  );
// "You choose" and similar: the user has handed over the decision.
export const youChoose = (n: string) =>
  /\b(?:you (?:choose|decide|pick)|your (?:choice|pick)|surprise me|up to you|whatever(?: you (?:like|want|recommend))?|no idea|don't know|not sure|kuch bhi|anything)\b/.test(
    n,
  );
// Friendly wording from the model is shown only if it makes no claim that code
// should be making: no numbers, prices, order status or allergy advice.
export function safeNote(note: string | undefined) {
  const s = note
    ?.replace(/\s+/g, " ")
    .trim()
    .match(/^[^.!?]+[.!]/)?.[0];
  return s &&
    s.length <= 160 &&
    !/[\d₹$<>{}@]|https?:|\b(?:orders?|ordered|ordering|placed|added|adding|carts?|cancel\w*|free|discount\w*|coupons?|refund\w*|deliver\w*|allerg\w*|safe\w*|contain\w*|guarantee\w*|cure\w*|heal\w*|eas(?:e|es|ing)|treat\w*|remed\w*|relie\w*|sooth\w*|prompt|instructions?|cheap\w*|budget|confirm\w*)\b/i.test(
      s,
    )
    ? s + " "
    : "";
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
// The model sometimes reads "no sweets" as a dairy allergy. An allergen that only
// the model found is saved for the chat only when the message supports it.
export const soundsLikeAllergy = (n: string) =>
  mentionedAllergens(n).length > 0 ||
  /allerg|intoleran|\bsick\b|\bill\b|react|swell|swol|hives|rash|itch|co?eliac|vegan|fasting|religi|upsets?\b|\b(?:can't|cannot|can not|must not|never) (?:eat|have|take|touch|digest)\b/.test(
    n,
  );
// Returns what to avoid and the text without those phrases, so that
// "dessert, no eggs" is never read as a request for egg dishes.
function splitAvoided(n: string) {
  const tagged = tagAllergens(n),
    found = new Set<string>();
  let rest = n;
  for (const pattern of AVOID)
    for (const m of tagged.matchAll(pattern))
      for (const a of tags(m[1])) found.add(a);
  if (
    /\b(?:throat (?:close|swell)|hives|anaphylaxis|break out in a rash)\b/.test(
      n,
    )
  )
    for (const key of tags(tagged)) found.add(key);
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
  // Alone, this is a taste and not a dish.
  if (/^chill?i(?:es|s)?$/.test(q)) return {};
  if (dish) return { dish };
  const left = tokens(q).filter((w) => !FILLER.has(stem(w)));
  return left.length ? { unsold: left.join(" ") } : {};
}

const cuisines = [...new Set(restaurants.map((r) => r.cuisine as string))];
// Hindi "do" is also an English verb, so the dish must follow it directly.
function quantityIn(n: string) {
  const t = tokens(n);
  for (let i = 0; i < t.length; i++) {
    if (!new RegExp("^" + NUMBER + "$").test(t[i])) continue;
    const next = t.slice(i + 1, i + (t[i] === "do" ? 2 : 5));
    if (/^(?:plate|portion|serving)s?$/.test(next[0]) || dishIn(next.join(" ")))
      return toNumber(t[i]);
  }
}
const unwanted =
  /\b(?:not|but no|instead of|other than|except|tired of|hates?|dislikes?|(?:don't|dont|doesn't|do not) (?:want|like)) (?:a |the |any )?(\w+)/g;
// "Dosa, no wait, idli": only what follows the correction counts.
function corrected(n: string) {
  const after = n.match(
    /^.*\b(?:no wait|wait no|scratch that|i mean|make that|but actually)\b(.*)$/,
  )?.[1];
  return after && dishIn(after) ? after : n;
}
// "A masala dosa and two idlis" names two dishes; "biryani or dosa" does not.
export function dishesIn(text: string) {
  const { rest } = splitAvoided(normalise(text));
  const items: { dish: string; quantity: number }[] = [];
  for (const part of corrected(rest)
    .replace(unwanted, " ")
    .split(/,|&|\+|\b(?:and|with|plus|aur|along with)\b/)) {
    const dish = / or /.test(part) ? undefined : dishIn(part);
    // "Pav bhaji with extra pav" is still one dish.
    if (
      dish &&
      !items.some((i) => dish.split(" ").every((w) => i.dish.includes(w)))
    )
      items.push({ dish, quantity: quantityIn(part) || 1 });
  }
  return items;
}
export function readRequest(text: string) {
  const full = normalise(text);
  const { avoid, rest: all } = splitAvoided(full);
  const rest = corrected(all);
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
      /(?:\b(?:under|below|(?:nothing|not) over|(?:no|not) more than|budget(?: of| is)?|within|less than|up ?to|max(?:imum)?|at most|cheaper than|rs\.?|inr)|₹) ?(?:₹|rs\.?|inr)? ?(\d+)\b/,
    ) ||
    n.match(/\b(\d+) ?(?:rupees?|rs|bucks|inr|\/-|ke andar|se kam|tak)(?!\w)/);
  const max_price =
    money && Number(money[1]) > 0 ? Number(money[1]) : undefined;
  if (max_price) n = n.replace(money![0], " ");

  const notVeg =
    /\bnon[ -]?veg(?:etarian)?\b|\bnot (?:a |an )?(?:pure )?veg(?:etarian|gie)?\b/g;
  const saysNotVeg = notVeg.test(n),
    wantsMeat = /\bnon[ -]?veg/.test(n);
  n = n.replace(notVeg, " ");
  // Words the user ruled out, if they can appear in a dish name.
  const noSweets =
    /\b(?:no|not|don't|hate|without|sick of)\b[^,.]*\b(?:sweets?|desserts?|meetha)\b/.test(
      n,
    );
  const without = [...n.matchAll(unwanted)]
    .map((m) => stem(m[1]))
    .filter((w) => dishIn(w));
  const wanted = n.replace(unwanted, " ");
  const mild =
    /\bnot (?:too |very |that |so )?spicy\b|\bless spicy\b|\bmilder\b|\bno spice\b|\bmild\b|\b(?:can't|cannot|can not|doesn't|don't) (?:handle|take|eat|tolerate|like|have) (?:too much |much |any )?(?:chill?i(?:es)?|spicy?|spices?|spicy food|heat)\b|\b(?:no|without|less) chill?i(?:es)?\b|\bkam (?:teekha|tikha|mirch)\b/.test(
      n,
    );

  const named = dishIn(wanted);
  const dish = mild && named === "chilli" ? undefined : named;

  let quantity = quantityIn(n);
  const people = n.match(
    new RegExp(
      "\\b(?:for|feed(?:ing)?|(?:party|group|family) of) " +
        NUMBER +
        "\\b|\\b" +
        NUMBER +
        " (?:people|friends|guests|of us|log)\\b",
    ),
  );
  const heads = people?.[1] || people?.[2];
  if (!quantity && heads && heads !== "do" && toNumber(heads) <= 20)
    quantity = toNumber(heads);

  return {
    avoid,
    place,
    dish,
    without,
    noSweets,
    best: bestIn(n),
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
      cuisines.find(
        (c) => n.includes(c.toLowerCase()) && !(noSweets && c === "Desserts"),
      ) ||
      (!noSweets && /\bdesserts?\b|\bmeetha\b|\bsweets?\b/.test(n)
        ? "Desserts"
        : /\blight\b|\bhealthy\b|\bhal[ck]a\b/.test(n)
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
  const m = n.match(
    /^(?:(?:raise|change|set)(?: it| my budget| the limit)? to |up to |budget |under )?(?:₹|rs\.? ?)?(\d{1,6})(?: rupees| rs)?$/,
  );
  return m ? Number(m[1]) : undefined;
}
