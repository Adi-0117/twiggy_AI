import test from "node:test";
import assert from "node:assert/strict";
import { boot } from "./harness.ts";

process.env.ANTHROPIC_API_KEY = "stub";
process.env.NODE_OPTIONS =
  "--import " + new URL("./model-stub.mjs", import.meta.url).href;
const { request, url } = await boot(3126);
const profile = {
  diet: "nonveg",
  allergens: [],
  city: "Bengaluru",
  budget: 3000,
};
const ask = async (text: string) => {
  const { token } = await request("/api/eval/token", profile);
  const events: any[] = await request("/api/chat", { text }, token);
  return { events, dishes: events.flatMap((e) => e.dishes || []) };
};
const code = async (path: string, init: RequestInit) => {
  const r = await fetch(url + path, init);
  await r.arrayBuffer();
  return r.status;
};

test("a missing reference gets one clarification before searching", async () => {
  for (const q of ["something nice", "make it three"]) {
    const { events, dishes } = await ask(q);
    assert.equal(dishes.length, 0);
    assert.equal(
      events
        .map((e) => e.text)
        .join("")
        .split("?").length,
      2,
    );
    assert(
      !events.some(
        (e) => e.tool === "update_cart" || e.tool === "search_restaurants",
      ),
    );
  }
});
test("per-portion search and follow-up preserve the selected dish and total limit", async () => {
  const { token } = await request("/api/eval/token", {
    ...profile,
    city: "Hyderabad",
    budget: 500,
  });
  const chat = (text: string) => request("/api/chat", { text }, token);
  const events = await chat("chicken biryani for two");
  const options = events.flatMap((e: any) => e.dishes || []);
  assert(!events.some((e: any) => e.notice));
  assert.equal(options.length, 1);
  assert(options[0].price <= 250);
  await chat("Add it");
  const { pending } = await request("/api/me", undefined, token);
  assert.equal(pending.items[0].id, options[0].id);
  assert.equal(pending.items[0].quantity, 2);
  assert.equal(pending.total, options[0].price * 2);
});
test("Claude reads real tool results, recovers from empty searches and streams its answer", async () => {
  const { events, dishes } = await ask("narrow query");
  assert(!events.some((e) => e.notice));
  assert.equal(events.filter((e) => e.tool === "search_restaurants").length, 2);
  assert(dishes.length && dishes.every((d) => d.spice_level >= 4));
  assert(events.filter((e) => e.text).length >= 2);
});
test("invalid cart tool input keeps previously recorded restrictions", async () => {
  const { events, dishes } = await ask("allergy correction");
  assert(!events.some((e) => e.notice));
  assert(dishes.length && dishes.every((d) => !d.allergens.includes("dairy")));
});
test("unknown dish IDs and unsafe model wording are rejected", async () => {
  const { events, dishes } = await ask("sneaky evening");
  assert(!events.some((e) => e.notice));
  assert(dishes.length && dishes.every((d) => d.id !== "D9999"));
  assert.doesNotMatch(events.map((e) => e.text).join(""), /placed/i);
});
test("the model cannot place or cancel an order", async () => {
  const { token } = await request("/api/eval/token", profile);
  const chat = (text: string) => request("/api/chat", { text }, token);
  const me = () => request("/api/me", undefined, token);
  await chat("order masala dosa");
  assert((await me()).pending);
  for (const text of ["splendid choice", "bin that order"]) {
    const events = await chat(text);
    assert(
      !events.some(
        (e: any) =>
          e.notice || ["place_order", "cancel_order"].includes(e.tool),
      ),
    );
    if (text === "splendid choice") {
      assert.equal((await me()).orders.length, 0);
      await chat("preview");
      await chat("yes");
    }
  }
  assert.equal((await me()).orders[0].status, "PLACED");
});
test("provider errors, truncated tool calls and runaway loops have bounded fallback", async () => {
  for (const q of ["provider down", "truncated", "loop"]) {
    const { events } = await ask(q);
    assert(events.some((e) => e.notice));
    assert(events.filter((e) => e.usage).length <= 6);
    assert(!events.some((e) => e.tool === "update_cart"));
  }
});
test("the screenshot list survives corrections, history and topic changes", async () => {
  const { token } = await request("/api/eval/token", {
    ...profile,
    city: "Delhi",
    diet: "veg",
    budget: 500,
  });
  const chat = async (text: string) => {
    const events: any[] = await request("/api/chat", { text }, token);
    assert(!events.some((e) => e.notice), JSON.stringify(events));
    return {
      text: events.map((e) => e.text).join(""),
      ids: events.flatMap((e) => e.dishes || []).map((d) => d.id),
    };
  };
  const ids = ["D1865", "D1854", "D0505"];
  assert.deepEqual((await chat("remember screenshot")).ids, ids);
  for (const text of [
    "order all of these",
    "no, order all the options u showed me",
  ]) {
    const answer = await chat(text);
    assert.match(answer.text, /₹773/);
    assert.match(answer.text, /₹273/);
    assert.match(answer.text, /one restaurant/);
  }
  await chat("yes");
  const me = await request("/api/me", undefined, token);
  assert.equal(me.cart.total, 0);
  assert(!me.pending);
  assert.equal(me.orders.length, 0);
  assert.deepEqual(
    me.history[0].dishes.map((d: any) => d.id),
    ids,
  );
  await chat("show me desserts");
  for (let i = 0; i < 3; i++) await chat("no more suggestions");
  assert.deepEqual((await chat("restore the spicy set")).ids, ids);
});
test("multi-item quotes do not write and combined quantities produce one preview", async () => {
  const { token } = await request("/api/eval/token", {
    ...profile,
    city: "Delhi",
  });
  const chat = (text: string) => request("/api/chat", { text }, token);
  const me = () => request("/api/me", undefined, token);
  await chat("show me two from the same restaurant");
  await chat("what if I order both?");
  assert.equal((await me()).cart.total, 0);
  await chat("two of the first and one of the last");
  const state = await me();
  assert.equal(state.pending.total, 953);
  assert.deepEqual(
    state.pending.items.map((i: any) => i.quantity),
    [2, 1],
  );
  assert.equal(state.orders.length, 0);
  await chat("yes");
  assert.equal((await me()).orders[0].total, 953);
});
test("cheapest means the lowest price in the actual displayed list", async () => {
  const { token } = await request("/api/eval/token", {
    ...profile,
    city: "Delhi",
  });
  const chat = (text: string) => request("/api/chat", { text }, token);
  const cards = (await chat("remember screenshot")).flatMap(
    (e: any) => e.dishes || [],
  );
  assert.equal(cards.length, 3);
  const [cheapest] = cards.sort((a: any, b: any) => a.price - b.price);
  const reply = await chat("the cheapest one");
  const preview = reply.find((e: any) => e.preview)?.preview;
  assert.equal(preview.items[0].id, cheapest.id);
  assert.equal(preview.total, cheapest.price);
});
test("ambiguous quantity edits invalidate checkout until a dish is named", async () => {
  const { token } = await request("/api/eval/token", {
    ...profile,
    city: "Delhi",
  });
  const chat = (text: string) => request("/api/chat", { text }, token);
  const me = () => request("/api/me", undefined, token);
  await chat("show me two from the same restaurant");
  await chat("two of the first and one of the last");
  const before = await me();
  assert(before.pending);
  const response = await chat("make it two");
  assert.match(response.map((e: any) => e.text).join(""), /which dish/i);
  await chat("yes");
  const after = await me();
  assert.equal(after.orders.length, 0);
  assert.equal(after.pending, null);
  assert.deepEqual(after.cart, before.cart);
});
test("a model cannot remove a dish to satisfy a quantity and budget instruction", async () => {
  const { token } = await request("/api/eval/token", profile);
  const chat = (text: string) => request("/api/chat", { text }, token);
  await chat("order masala dosa");
  const before = await request("/api/me", undefined, token);
  assert(before.pending);
  const reply = await chat("make it two under 300");
  assert.match(reply.map((e: any) => e.text).join(""), /₹300 limit/);
  const after = await request("/api/me", undefined, token);
  assert.deepEqual(after.cart, before.cart);
  assert.equal(after.pending, null);
});
test("missing request bodies are client errors", async () => {
  const { token } = await request("/api/eval/token", profile);
  assert.equal(await code("/api/auth/login", { method: "POST" }), 400);
  assert.equal(
    await code("/api/chat", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
    }),
    400,
  );
});
test("a foreign origin is refused", async () => {
  const headers = { Origin: "https://example.com" };
  assert.equal(await code("/health", { headers }), 403);
});
test("an opaque origin is refused", async () => {
  assert.equal(await code("/health", { headers: { Origin: "null" } }), 403);
});
test("login attempts are limited", async () => {
  assert.equal(await flood("/api/auth/login"), 429);
});
test("the login limit cannot be avoided by changing letter case", async () => {
  assert.equal(await flood("/api/AUTH/login"), 429);
});
test("limits are counted per client across every spelling of a route", async () => {
  // The login tests above used up the account limit. A trailing slash or the
  // sign-up route must not open a second one, and other routes stay available.
  assert.equal(await flood("/api/auth/login/", 1), 429);
  assert.equal(await flood("/api/Auth/Signup", 1), 429);
  assert.equal(await code("/health", {}), 200);
});
test("a guest session never replaces a signed-in one", async () => {
  // A separate server, because the limit above also blocks sign-up here.
  const site = await boot(3129);
  const post = (path: string, body: unknown, cookie = "") =>
    fetch(site.url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  const signup = await post("/api/auth/signup", {
    ...profile,
    email: "guest-check-" + Date.now() + "@example.com",
    password: "local-test-only-123",
  });
  const cookie = signup.headers.get("set-cookie")!.split(";")[0];
  const kept = await post("/api/guest", {}, cookie);
  assert.equal(kept.status, 200);
  assert.equal(kept.headers.get("set-cookie"), null);
  const me = await fetch(site.url + "/api/me", { headers: { cookie } });
  assert.equal((await me.json()).guest, false);
  // Visitors without a session, or with a dead one, still get a guest account.
  assert((await post("/api/guest", {})).headers.get("set-cookie"));
  const dead = "twiggy=" + "0".repeat(48);
  assert((await post("/api/guest", {}, dead)).headers.get("set-cookie"));
});
async function flood(path: string, attempts = 45) {
  let last = 0;
  for (let i = 0; i < attempts; i++)
    last = await code(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  return last;
}
