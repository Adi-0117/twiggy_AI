import express from "express";
import { toolsFor } from "./mcp.ts";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import {
  account,
  change,
  register,
  login,
  logout,
  Problem,
  profile,
} from "./store.ts";
import { cart, run, reset, show, specs } from "./commerce.ts";
import { chat } from "./agent.ts";
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
const hits = new Map<string, number>();
setInterval(() => hits.clear(), 60000).unref();
app.use((req, res, next) => {
  res
    .set("Cache-Control", "no-store")
    .set("X-Content-Type-Options", "nosniff")
    .set("X-Frame-Options", "DENY");
  if (
    req.headers.origin &&
    new URL(req.headers.origin).host !== req.headers.host
  )
    return res.sendStatus(403);
  const key =
    (process.env.VERCEL
      ? req.ip + String(req.headers["x-vercel-forwarded-for"])
      : req.ip || "") + req.path;
  const n = (hits.get(key) || 0) + 1;
  hits.set(key, n);
  if (
    n >
    (req.path === "/api/chat" ? 80 : req.path.includes("/auth/") ? 40 : 3000)
  )
    return res.sendStatus(429);
  next();
});
app.get("/health", (_, res) =>
  res.json({
    ok: true,
    claude: !!process.env.ANTHROPIC_API_KEY,
    storage: process.env.DATABASE_URL
      ? "postgres"
      : process.env.VERCEL
        ? "temporary"
        : "sqlite",
  }),
);
app.post("/api/guest", async (req, res) => {
  const { token } = await register({ diet: "veg", city: "Bengaluru" }, true);
  res
    .cookie("twiggy", token, {
      httpOnly: true,
      sameSite: "strict",
      secure: req.headers["x-forwarded-proto"] === "https",
    })
    .json({ ok: true });
});
app.post("/api/eval/token", async (req, res) => {
  res.json(await register(req.body, true));
});
for (const [route, fn] of [
  ["login", login],
  ["signup", register],
] as const)
  app.post("/api/auth/" + route, async (req, res) => {
    const { token } = await fn(req.body);
    res.cookie("twiggy", token, {
      httpOnly: true,
      sameSite: "strict",
      secure: !!(req.secure || req.headers["x-forwarded-proto"] === "https"),
      maxAge: 604800000,
    });
    res.json({ ok: true });
  });
app.use(["/api", "/mcp"], async (req, res, next) => {
  const token =
    req.headers.authorization?.match(/^Bearer ([a-f0-9]{48})$/i)?.[1] ||
    (!req.originalUrl.startsWith("/mcp")
      ? req.headers.cookie?.match(/(?:^|; )twiggy=([a-f0-9]{48})/)?.[1]
      : null);
  if (!token) throw new Problem("Sign in required", 401);
  res.locals.token = token;
  res.locals.user = await account(token);
  next();
});
app.post("/mcp", async (req, res) => {
  const m = toolsFor(res.locals.token);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on("close", () => void m.close());
  await m.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
app.all("/mcp", (_, res) => res.sendStatus(405));
app.get("/api/me", (_, res) => {
  const s = res.locals.user.state;
  res.json({
    guest: s.evaluation,
    profile: s.profile,
    cart: cart(s),
    orders: s.orders.slice(0, 30).map(show),
    pending: s.pending?.expires_at > Date.now() ? s.pending : null,
    claude: !!process.env.ANTHROPIC_API_KEY,
  });
});
app.post("/api/reset-chat", async (_, res) => {
  res.json(
    await change(res.locals.token, (s) => {
      s.context = {};
      delete s.pending;
      return { ok: true };
    }),
  );
});
app.post("/api/logout", async (_, res) => {
  await logout(res.locals.token);
  res.clearCookie("twiggy").json({ ok: true });
});
app.put("/api/profile", async (req, res) => {
  const p = profile.parse(req.body);
  res.json(
    await change(res.locals.token, (s) => {
      s.profile = p;
      s.cart = [];
      s.context = {};
      reset(s);
      return { ok: true };
    }),
  );
});
app.post("/api/tools/:name", async (req, res) => {
  res.json(await run(res.locals.token, req.params.name, req.body));
});
app.get("/api/restaurants", async (_, res) => {
  res.json(await run(res.locals.token, "search_restaurants", { limit: 20 }));
});
app.get("/api/restaurants/:id/menu", async (req, res) => {
  res.json(
    await run(res.locals.token, "get_menu", { restaurant_id: req.params.id }),
  );
});
app.get("/api/orders/:id/events", async (req, res) => {
  const token = res.locals.token;
  const get = () => run(token, "track_order", { order_id: req.params.id });
  let order = await get(),
    previous = "";
  res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  while (!res.destroyed) {
    if (order.status !== previous) {
      previous = order.status;
      res.write("data: " + JSON.stringify(order) + "\n\n");
    } else res.write(": heartbeat\n\n");
    if (["DELIVERED", "CANCELLED"].includes(previous)) break;
    await new Promise((r) => setTimeout(r, 2500));
    try {
      order = await get();
    } catch {
      break;
    }
  }
  res.end();
});
app.post("/api/chat", async (req, res) => {
  const text = z.string().trim().min(1).max(800).parse(req.body.text);
  res.set({
    "Content-Type": "application/x-ndjson",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  const emit = (e: any) => res.write(JSON.stringify(e) + "\n");
  try {
    await chat(res.locals.token, text, res.locals.user.state, emit);
  } catch (e) {
    emit({ text: message(e) });
  }
  res.end();
});
app.use(express.static("web/dist"));
function message(e: any) {
  return e instanceof Problem
    ? e.message
    : e instanceof z.ZodError
      ? "Check the supplied fields: " +
        e.issues.map((i) => i.path.join(".") + " " + i.message).join(", ")
      : "Request failed. Please retry.";
}
app.use((e: any, _req: any, res: any, _next: any) => {
  if (!(e instanceof Problem || e instanceof z.ZodError))
    console.error(e.name, e.code);
  res
    .status(e.status || (e instanceof z.ZodError ? 400 : 500))
    .json({ error: message(e) });
});
export default app;
if (!process.env.VERCEL)
  app.listen(Number(process.env.PORT || 3000), "0.0.0.0", () =>
    console.log("Twiggy listening on " + (process.env.PORT || 3000)),
  );
