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

test("an overlong model question does not discard the rest of the plan", async () => {
  const { events, dishes } = await ask("long question");
  assert(!events.some((e) => e.notice));
  assert(dishes.length);
});
test("an invalid model quantity keeps the allergens the model found", async () => {
  const { events, dishes } = await ask("bad quantity");
  assert(!events.some((e) => e.notice));
  assert(dishes.length);
  assert(dishes.every((d) => !d.allergens.includes("dairy")));
});
test("a model query with no literal match is broadened", async () => {
  const { dishes } = await ask("narrow query");
  assert(dishes.length && dishes.every((d) => d.spice_level >= 4));
});
test("the model alone can never place or cancel an order", async () => {
  const { token } = await request("/api/eval/token", profile);
  const chat = (text: string) => request("/api/chat", { text }, token);
  const me = () => request("/api/me", undefined, token);
  await chat("order a masala dosa");
  await request("/api/tools/add_to_cart", { dish_id: "D2118" }, token);
  await chat("preview");
  await chat("splendid choice");
  const asked = await me();
  assert.equal(asked.orders.length, 0);
  assert(asked.pending);
  await chat("yes");
  await chat("bin that order");
  assert.equal((await me()).orders[0].status, "PLACED");
});
test("a friendly model sentence is shown only when it makes no claims", async () => {
  const text = async (t: string) =>
    (await ask(t)).events.map((e) => e.text || "").join("");
  assert.match(
    await text("gloomy evening"),
    /^Gloomy evenings call for comfort\. My pick/,
  );
  const sneaky = await text("sneaky evening");
  assert.match(sneaky, /^My pick/);
  assert.doesNotMatch(sneaky, /placed|free/);
});
test("small talk and unsupported requests keep the open order", async () => {
  const { token } = await request("/api/eval/token", profile);
  const chat = async (text: string) =>
    (await request("/api/chat", { text }, token))
      .map((e: any) => e.text || "")
      .join("");
  await chat("order a masala dosa");
  assert.match(
    await chat("sing to me"),
    /^I only sing about food\. Shall I place/,
  );
  assert.match(await chat("pour it in a tiffin"), /can’t do that/);
  assert((await request("/api/me", undefined, token)).pending);
  await chat("yes");
  assert.equal((await request("/api/me", undefined, token)).orders.length, 1);
});
test("the model alone cannot add its choice or replace a cart", async () => {
  const { token } = await request("/api/eval/token", profile);
  const chat = (text: string) => request("/api/chat", { text }, token);
  const cart = async () => (await request("/api/me", undefined, token)).cart;
  await chat("show me desserts");
  await chat("the pudding");
  assert.equal((await cart()).items.length, 0);
  await chat("order a masala dosa");
  await chat("something else instead");
  await chat("go on then");
  assert.match((await cart()).items[0].name, /^Masala Dosa/);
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
