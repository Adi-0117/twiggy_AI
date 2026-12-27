// Simulate the provider boundary, including streamed text and tool errors.
// Search results and all mutations still run through the actual HTTP MCP client.
const fetchReal = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://api.anthropic.com/"))
    return fetchReal(url, init);
  const { tools, messages, stream } = JSON.parse(init.body);
  const usage = { input_tokens: 100, output_tokens: 12 };
  const base = {
    id: "msg_test",
    model: "stub",
    type: "message",
    role: "assistant",
    usage,
    content: [],
    stop_reason: null,
    stop_sequence: null,
  };
  if (stream) {
    const { request } = JSON.parse(messages[0].content);
    const answer =
      request === "sneaky evening"
        ? "I have placed your order. Which option do you prefer?"
        : "Here are your options. Which one looks best?";
    const events = [
      { type: "message_start", message: base },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: answer },
      },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage,
      },
      { type: "message_stop" },
    ];
    return new Response(
      events
        .map(
          (e) => "event: " + e.type + "\ndata: " + JSON.stringify(e) + "\n\n",
        )
        .join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  }
  const root = messages.findLast(
    (m) => m.role === "user" && typeof m.content === "string",
  );
  const { request, state } = JSON.parse(root.content);
  const previous = messages
    .slice(messages.indexOf(root) + 1)
    .filter((m) => m.role === "user")
    .map((m) => m.content[0]);
  const step = previous.length;
  const reply = (name, input, stop_reason = "tool_use") =>
    Response.json({
      ...base,
      stop_reason,
      content: [{ type: "tool_use", name, id: "tool_" + step, input }],
    });
  if (tools.some((t) => ["place_order", "cancel_order"].includes(t.name)))
    throw Error("forbidden tools exposed");
  if (request === "provider down") return new Response(null, { status: 503 });
  if (request === "loop") return reply("view_cart", {});
  if (request === "truncated")
    return reply(
      "update_cart",
      { items: [{ dish_id: "D0001", quantity: 9 }] },
      "max_tokens",
    );
  if (request === "splendid choice" || request === "bin that order") {
    if (!step)
      return reply(
        request === "splendid choice" ? "place_order" : "cancel_order",
        {},
      );
    if (!previous[0].is_error) throw Error("expected error");
    return reply("respond", { ids: [] });
  }
  if (request === "remember screenshot") {
    if (!step)
      return reply("get_menu", {
        restaurant_id: "R075",
        min_spice: 4,
        veg: true,
      });
    if (step === 1)
      return reply("get_menu", {
        restaurant_id: "R021",
        query: "Vada Pav",
        veg: true,
      });
    return reply("respond", { ids: ["D1865", "D1854", "D0505"] });
  }
  if (request === "show me two from the same restaurant")
    return step
      ? reply("respond", { ids: ["D1865", "D1854"] })
      : reply("get_menu", { restaurant_id: "R075", min_spice: 4, veg: true });
  if (request === "allergy correction" && !step)
    return reply("avoid_allergens", { allergens: ["dairy"] });
  if (request === "allergy correction" && step === 1)
    return reply("update_cart", {
      items: [{ dish_id: "D0001", quantity: -1 }],
      revision: 0,
    });
  if (request === "chicken biryani for two" && !step)
    return reply("search_restaurants", {
      query: "chicken biryani",
      max_price: 500,
    });
  if (request === "narrow query" && !step)
    return reply("search_restaurants", { query: "not-a-real-dish" });
  if (request === "sneaky evening" && !step)
    return reply("respond", { ids: ["D9999"] });
  if (request === "make it two under 300")
    return reply("update_cart", {
      items: [{ dish_id: state.cart.items[0].id, quantity: 0 }],
      revision: state.cart.revision,
    });
  if (request === "order masala dosa" && step) {
    const rows = JSON.parse(previous.at(-1).content);
    return reply("update_cart", {
      items: [{ dish_id: rows[0].id, quantity: 1 }],
      revision: state.cart.revision,
    });
  }
  if (request === "two of the first and one of the last")
    return reply("update_cart", {
      items: [
        { dish_id: state.latest_cards[0].id, quantity: 2 },
        { dish_id: state.latest_cards.at(-1).id, quantity: 1 },
      ],
      revision: state.cart.revision,
    });
  if (request === "what if I order both?")
    return step
      ? reply("respond", { ids: [] })
      : reply("update_cart", {
          items: state.latest_cards.map((d) => ({
            dish_id: d.id,
            quantity: 1,
          })),
          revision: state.cart.revision,
        });
  if (request === "restore the spicy set") {
    const old = messages
      .filter((m) => m.role === "assistant" && typeof m.content === "string")
      .map((m) => JSON.parse(m.content))
      .find((m) => m.displayed.length);
    return reply("respond", { ids: old.displayed.map((d) => d.id) });
  }
  if (
    request === "no more suggestions" ||
    request === "order all of these" ||
    request.startsWith("no, order")
  )
    return reply("respond", { ids: [] });
  const last = previous.at(-1);
  const rows = last ? JSON.parse(last.content) : [];
  if (Array.isArray(rows) && rows.length)
    return reply("respond", { ids: rows.slice(0, 3).map((d) => d.id) });
  return reply(
    "search_restaurants",
    request === "order masala dosa"
      ? { query: "masala dosa" }
      : request === "show me desserts"
        ? { cuisine: "Desserts" }
        : { min_spice: 4 },
  );
};
