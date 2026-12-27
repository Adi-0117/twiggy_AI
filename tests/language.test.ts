import test from "node:test";
import assert from "node:assert/strict";
const {
  approves,
  changeIn,
  choiceIn,
  dishesIn,
  safeNote,
  soundsLikeAllergy,
  declines,
  avoided,
  readRequest,
  normalise,
  orderWords,
} = await import("../src/language.ts");
const n = normalise;

test("only an unconditional yes approves an order", () => {
  for (const s of [
    "Yes",
    "yes please",
    "Yes, place the order.",
    "ok go ahead",
    "haan ji, kar do",
    "sure, confirm it",
    "place it",
  ])
    assert(approves(n(s)), s);
  for (const s of [
    "yes but make it two",
    "yes if it has no dairy",
    "is it okay?",
    "is it ok for a dairy allergy",
    "yes, no peanuts",
    "yes or no",
    "don't place the order",
    "do not confirm",
    "not yes",
    "yesterday's order",
    "yes 2",
    "ok wait",
    "perfect",
    "order",
    "",
  ])
    assert(!approves(n(s)), s);
});
test("refusals are recognised and requests are not mistaken for them", () => {
  for (const s of [
    "no",
    "No thanks",
    "wait, don't place the order yet",
    "nahi",
    "cancel preview",
  ])
    assert(declines(n(s)), s);
  for (const s of ["no peanuts", "no, make it two", "not spicy", "yes"])
    assert(!declines(n(s)), s);
});
test("allergen lists, synonyms and Hinglish", () => {
  const cases: [string, string[]][] = [
    ["allergic to peanuts, dairy and soy", ["dairy", "peanut", "soy"]],
    ["no gluten or dairy", ["dairy", "gluten"]],
    ["nut-free dessert", ["peanut", "tree_nut"]],
    ["peanuts nahi", ["peanut"]],
    ["I'm vegan", ["dairy", "egg"]],
    ["eggless brownie", ["egg"]],
    ["I can't have cashews", ["tree_nut"]],
    ["egg fried rice please", []],
    ["prawn curry", []],
    ["I am not allergic to peanuts", []],
  ];
  for (const [s, want] of cases)
    assert.deepEqual(avoided(n(s)).sort(), want, s);
});
test("times, prices, quantities and diets are not confused", () => {
  const is = (s: string, want: any) => {
    const r: any = readRequest(s);
    for (const k of Object.keys(want)) assert.equal(r[k], want[k], s + " " + k);
  };
  is("spicy under 300 that arrives in 30 minutes", {
    max_price: 300,
    max_eta: 30,
  });
  is("under 30 minutes", { max_price: undefined, max_eta: 30 });
  is("under ₹1,200 within half an hour", { max_price: 1200, max_eta: 30 });
  is("order 10 paneer biryanis", { quantity: 10, dish: "paneer biryani" });
  is("do you have masala dosa", { quantity: undefined, dish: "masala dosa" });
  is("do plate idli", { quantity: 2, dish: "idli" });
  is("chicken biryani for two", { quantity: 2, dish: "chicken biryani" });
  is("order from Dosa House 41, whatever they recommend", {
    place: "Dosa House 41",
    quantity: undefined,
    dish: undefined,
  });
  is("non veg biryani", { veg: false, wantsMeat: true });
  is("I am not vegetarian", { veg: false, wantsMeat: false });
  is("I'm vegan", { veg: true });
});
test("only an instruction adds to the cart", () => {
  assert.equal(orderWords(n("order a masala dosa")), "yes");
  assert.equal(orderWords(n("can you order me a dosa?")), "yes");
  for (const s of [
    "what can I order?",
    "don't order, just show me",
    "before I order, what is good",
  ])
    assert.equal(orderWords(n(s)), "no", s);
});
test("follow-ups are told apart", () => {
  for (const [s, change] of [
    ["something cheaper", "cheaper"],
    ["that's too expensive", "cheaper"],
    ["aur sasta dikhao", "cheaper"],
    ["ok but faster", "faster"],
    ["what else do you have", "different"],
    ["not that one", "different"],
    ["show me dosa", undefined],
  ] as const)
    assert.equal(changeIn(n(s)), change, s);
  for (const [s, choice] of [
    ["the second one", 1],
    ["ok, I'll take the third", 2],
    ["option 9", 8],
    ["the last one please", "last"],
    ["the cheapest one", "cheapest"],
    ["add 2 more", undefined],
    ["which is the cheapest?", undefined],
  ] as const)
    assert.equal(choiceIn(n(s)), choice, s);
});
test("several dishes, corrections and dislikes", () => {
  assert.deepEqual(dishesIn("a masala dosa and two idlis"), [
    { dish: "masala dosa", quantity: 1 },
    { dish: "idli", quantity: 2 },
  ]);
  assert.equal(dishesIn("biryani or dosa").length, 0);
  assert.equal(dishesIn("pav bhaji with extra pav").length, 1);
  assert.equal(readRequest("dosa, no wait, idli").dish, "idli");
  assert.equal(readRequest("chiken briyani").dish, "chicken biryani");
  assert.equal(readRequest("no desserts please").cuisine, undefined);
  assert.equal(readRequest("she can't handle chilli").mild, true);
  // A correction must never lose an allergy stated before it.
  assert.deepEqual(readRequest("no peanuts, dosa, no wait, idli").avoid, [
    "peanut",
  ]);
});
test("a taste is not remembered as an allergy", () => {
  for (const s of [
    "milk makes me sick",
    "peanuts and I don't get along",
    "my son swells up with shrimp",
    "I'm coeliac",
  ])
    assert(soundsLikeAllergy(n(s)), s);
  assert(!soundsLikeAllergy(n("not in the mood for sweets")));
});
test("model wording that claims facts is dropped", () => {
  assert.equal(
    safeNote("Rainy days call for comfort."),
    "Rainy days call for comfort. ",
  );
  for (const s of [
    "Your order is on its way!",
    "This is safe for your allergy.",
    "Only 99 today!",
    "Get it free.",
    "Gentle options to ease a fever.",
    "What would you like?",
    undefined,
  ])
    assert.equal(safeNote(s), "", s);
});
