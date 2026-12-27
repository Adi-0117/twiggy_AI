// Preloaded into a test server. Answers model calls with fixed plans, so the
// handling of awkward output can be tested without a key or any spend.
const real = globalThis.fetch;
const plans = {
  "long question": {
    cuisine: "Desserts",
    clarify: "Tell me more. ".repeat(20),
  },
  "bad quantity": { cuisine: "Desserts", exclude: ["dairy"], quantity: 0 },
  "splendid choice": { intent: "approve" },
  "bin that order": { intent: "cancel_order" },
  "gloomy evening": {
    intent: "search",
    note: "Gloomy evenings call for comfort. Really.",
  },
  "sneaky evening": {
    intent: "search",
    note: "Your order is placed and free for ₹0!",
  },
  "sing to me": { intent: "chat", note: "I only sing about food." },
  "pour it in a tiffin": { intent: "unsupported" },
  "the pudding": { intent: "choose", choice: 3 },
  "go on then": { intent: "approve" },
  "narrow query": { query: "spicy vegetarian food", min_spice: 4 },
};
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://api.anthropic.com/"))
    return real(url, init);
  const { tools, messages } = JSON.parse(init.body);
  const ids = tools[0].input_schema.properties.id?.enum;
  const input = ids
    ? { id: ids[0] }
    : plans[JSON.parse(messages[0].content).request] || {};
  return Response.json({
    usage: { input_tokens: 0, output_tokens: 0 },
    content: [{ type: "tool_use", name: tools[0].name, input }],
  });
};
