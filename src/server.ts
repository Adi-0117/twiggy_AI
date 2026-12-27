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
import { cart, run, reset, show, dishById, restaurants } from "./commerce.ts";
import { approves, normalise } from "./language.ts";
import { chat } from "./agent.ts";
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
// A request without a body is validated like an empty one.
app.use((req, _res, next) => {
  req.body ??= {};
  next();
});
// Matched the way the router matches: any letter case, optional last slash.
const LIMITS = [
  { name: "chat", route: /^\/api\/chat\/?$/i, max: 80 },
  { name: "auth", route: /^\/api\/auth\//i, max: 40 },
  { name: "other", route: /^/, max: 3000 },
];
const hits = new Map<string, number>();
setInterval(() => hits.clear(), 60000).unref();
app.use((req, res, next) => {
  res
    .set("Cache-Control", "no-store")
    .set("X-Content-Type-Options", "nosniff")
    .set("X-Frame-Options", "DENY");
  const { origin, host } = req.headers;
  // "null" and malformed origins do not parse, and are refused like foreign ones.
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== host))
    return res.sendStatus(403);
  const limit = LIMITS.find((l) => l.route.test(req.path))!;
  const key =
    limit.name +
    " " +
    req.ip +
    (process.env.VERCEL ? " " + req.headers["x-vercel-forwarded-for"] : "");
  const n = (hits.get(key) || 0) + 1;
  hits.set(key, n);
  if (n > limit.max) return res.sendStatus(429);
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
const sessionCookie = (req: express.Request) =>
  req.headers.cookie?.match(/(?:^|; )twiggy=([a-f0-9]{48})/)?.[1];
app.post("/api/guest", async (req, res) => {
  // The page asks for a guest when it does not know the user yet. If a session
  // already works, keep it: replacing the cookie would sign the user out.
  const current = sessionCookie(req);
  if (current) {
    const known = await account(current).catch((e) => {
      if (e.status === 401) return null;
      throw e;
    });
    if (known) return void res.json({ ok: true });
  }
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
    (!req.originalUrl.startsWith("/mcp") ? sessionCookie(req) : null);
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
    history: (s.talk ?? []).map(
      ({ user, genie, cards }: import("./domain.ts").Exchange) => ({
        user,
        genie,
        dishes: cards?.map((c) => {
          const d = dishById(c.id);
          return {
            ...d,
            ...c,
            restaurant: restaurants.find((r) => r.id === d?.restaurant_id)
              ?.name,
          };
        }),
      }),
    ),
    profile: s.profile,
    avoid: s.avoid || [],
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
      s.talk = [];
      s.avoid = [];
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
      s.talk = [];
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
    const state = res.locals.user.state;
    // Cookie approvals must match both the displayed amount's preview and its stage.
    if (
      approves(normalise(text).replace(/[.!]+$/, "")) &&
      (!req.headers.authorization?.match(/^Bearer [a-f0-9]{48}$/i) ||
        "confirmation_id" in req.body) &&
      ((state.pending?.confirmation_id ?? null) !==
        (req.body.confirmation_id ?? null) ||
        !!state.pending?.second !== (req.body.second === true))
    ) {
      emit({
        text: "Your preview changed. Check the current cart and request a new preview before confirming.",
      });
      return void res.end();
    }
    await chat(res.locals.token, text, state, emit);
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
