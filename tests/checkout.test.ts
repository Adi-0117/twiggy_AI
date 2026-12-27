import test from "node:test";
import assert from "node:assert/strict";
import { boot } from "./harness.ts";
import { connect } from "../src/agent.ts";

delete process.env.ANTHROPIC_API_KEY;
const { request, url } = await boot(3274);
const profile = { city: "Bengaluru", diet: "veg", budget: 3000 };
test("MCP receipts accept the full profile address length", async () => {
  const address = "A".repeat(200);
  const { token } = await request("/api/eval/token", { ...profile, address });
  const client = await connect(token, url);
  try {
    await client.listTools();
    async function invoke(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args });
      assert(!result.isError, JSON.stringify(result.content));
      return result.structuredContent as Record<string, unknown>;
    }
    await invoke("add_to_cart", { dish_id: "D0001" });
    const { confirmation_id } = await invoke("preview_order");
    const { order_id } = await invoke("place_order", { confirmation_id });
    assert(order_id);
    for (const name of ["track_order", "cancel_order"])
      assert.equal((await invoke(name, { order_id })).address, address);
    assert.equal((await request("/api/me", undefined, token)).orders.length, 1);
  } finally {
    await client.close();
  }
});

test("cookie approval binds to the displayed preview and extra approval stage", async () => {
  const { token } = await request("/api/eval/token", profile);
  const tool = (name: string, args = {}) =>
    request("/api/tools/" + name, args, token);
  async function approve(confirmation_id?: string, second = false) {
    const res = await fetch(url + "/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: "twiggy=" + token,
      },
      body: JSON.stringify({ text: "Yes", confirmation_id, second }),
    });
    assert.equal(res.status, 200);
    await res.text();
    return request("/api/me", undefined, token);
  }
  await tool("add_to_cart", { dish_id: "D0001" });
  const old = await tool("preview_order");
  await tool("edit_cart", { dish_id: "D0001", quantity: 6 });
  const fresh = await tool("preview_order");
  for (const key of [undefined, old.confirmation_id]) {
    const state = await approve(key);
    assert.equal(state.orders.length, 0);
    assert.equal(state.pending.second, undefined);
  }
  assert((await approve(fresh.confirmation_id)).pending.second);
  assert.equal((await approve(fresh.confirmation_id)).orders.length, 0);
  assert.equal(
    (await approve(fresh.confirmation_id, true)).orders[0].total,
    fresh.total,
  );
});

test("new allergy invalidates the previous checkout and survives history reload", async () => {
  const { token } = await request("/api/eval/token", profile);
  const chat = (text: string) => request("/api/chat", { text }, token);
  const events = await chat("order chilli paneer");
  const original = events.find((v: any) => v.preview).preview;
  assert(original.items[0].allergens.includes("dairy"));
  assert.equal(
    events.filter((v: any) => v.tool).length,
    events.filter((v: any) => v.result).length,
  );
  assert(events.some((v: any) => v.rationale));
  await chat("Does it contain dairy? I am allergic to dairy.");
  const state = await request("/api/me", undefined, token);
  assert.deepEqual(state.avoid, ["dairy"]);
  assert.equal(state.pending, null);
  assert.equal(state.cart.total, 0);
  assert.equal(state.history.length, 2);
  await request(
    "/api/tools/place_order",
    { confirmation_id: original.confirmation_id },
    token,
    422,
  );
  await request(
    "/api/tools/add_to_cart",
    { dish_id: original.items[0].id },
    token,
    422,
  );
  await request("/api/reset-chat", {}, token);
  assert.deepEqual((await request("/api/me", undefined, token)).history, []);
});

test("an edit with a tighter price applies even on a later direct preview", async () => {
  const { token } = await request("/api/eval/token", profile);
  const chat = (text: string) => request("/api/chat", { text }, token);
  await chat("order masala dosa");
  await chat("make it two under 200");
  await request("/api/tools/preview_order", {}, token, 422);
  await chat("yes");
  assert.equal((await request("/api/me", undefined, token)).orders.length, 0);
});
