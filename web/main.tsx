import { Trace, type Turn } from "./Trace.tsx";
import React, { useState as state, useEffect as effect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowUp,
  ArrowUpRight,
  MapPin,
  ChevronDown,
  ShoppingBag,
  History,
  Plus,
  Minus,
  UserRound,
  Mic,
  Volume2,
  VolumeX,
  X,
  Sparkles,
  Utensils,
  ShieldCheck,
  Check,
  Clock3,
  Star,
  Leaf,
  Flame,
  MessageCirclePlus,
} from "lucide-react";
import "@fontsource-variable/dm-sans";
import "@fontsource/fraunces/600.css";
import "@fontsource/fraunces/600-italic.css";
import "./style.css";
async function api(path: string, data?: any, method?: string) {
  const r = await fetch("/api/" + path, {
    method: method || (data ? "POST" : "GET"),
    headers: { "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!r.ok)
    throw Error(
      (await r.json().catch(() => null))?.error ||
        "Unable to connect. Try again.",
    );
  return r.json();
}
const cats = [
  "Biryani",
  "South Indian",
  "Chinese",
  "North Indian",
  "Street Food",
  "Healthy",
  "Desserts",
  "Seafood",
];
const defaults = {
  city: "Bengaluru",
  diet: "veg",
  budget: 500,
  allergens: [],
  address: "",
};
function Food({ index }: any) {
  return (
    <div
      className="photo"
      style={{
        backgroundPosition:
          (index % 3) * 50 + "% " + Math.floor(index / 3) * 50 + "%",
      }}
    />
  );
}
function Logo() {
  return (
    <span className="logo">
      <Utensils size={20} strokeWidth={3} />
    </span>
  );
}
function App() {
  const [me, set] = state<any>({
      profile: defaults,
      cart: { items: [], total: 0 },
      orders: [],
    }),
    [modal, open] = state(""),
    [text, input] = state(""),
    [chat, messages] = state<Turn[]>([]),
    [busy, wait] = state(false),
    [error, err] = state(""),
    [voice, sound] = state(false),
    [listen, hearing] = state(false),
    [active, setActive] = state<any>(null);
  const end = useRef<HTMLDivElement>(null),
    entry = useRef<HTMLInputElement>(null);
  const p = me.profile,
    c = me.cart,
    o = me.orders[0];
  async function refresh(restore = false) {
    const u = await api("me");
    if (restore) {
      const restored: Turn[] = (u.history || []).map(
        ({
          user,
          genie,
          dishes,
        }: {
          user: string;
          genie: string;
          dishes?: Turn["dishes"];
        }) => ({
          dishes,
          q: user,
          body: genie,
          tools: [],
        }),
      );
      if (u.pending)
        restored.push({
          q: "",
          body: "Current cart awaiting approval",
          tools: [],
          preview: u.pending,
        });
      messages(restored);
    }
    set(u);
    setActive(u.orders[0]);
    return u;
  }
  async function guard(fn: any) {
    err("");
    try {
      await fn();
    } catch (e: any) {
      err(e.message);
    }
  }
  async function ready() {
    if (
      !me.orders.length &&
      !me.guest &&
      !me.cart.revision &&
      me.cart.revision !== 0
    ) {
      await api("guest", {});
      await refresh();
    }
  }
  effect(() => {
    refresh(true).catch(() => {});
  }, []);
  effect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [chat]);
  // One stream per order. The browser resumes a dropped stream by itself, but
  // gives up for good after an error response, so that case is retried here.
  const finished = !o || ["CANCELLED", "DELIVERED"].includes(o.status);
  effect(() => {
    if (finished) return;
    let stream: EventSource, retry: ReturnType<typeof setTimeout>;
    const follow = () => {
      stream = new EventSource("/api/orders/" + o.order_id + "/events");
      stream.onmessage = (e) => {
        const v = JSON.parse(e.data);
        setActive(v);
        set((m: any) => ({ ...m, orders: [v, ...m.orders.slice(1)] }));
      };
      stream.onerror = () => {
        if (stream.readyState === EventSource.CLOSED)
          retry = setTimeout(follow, 3000);
      };
    };
    follow();
    return () => {
      clearTimeout(retry);
      stream.close();
    };
  }, [o?.order_id, finished]);
  async function send(q: string) {
    if (busy || !q.trim()) return;
    wait(true);
    input("");
    open("");
    const reply: Turn = { q, body: "", tools: [] };
    const update = () => messages([...chat, { ...reply }]);
    update();
    await guard(async () => {
      await ready();
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: q,
          confirmation_id: me.pending?.confirmation_id ?? null,
          second: !!me.pending?.second,
        }),
      });
      if (!r.ok) throw Error("Please sign in or refresh the page.");
      const reader = r.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split("\n");
        buf = lines.pop()!;
        for (const line of lines) {
          const v = JSON.parse(line);
          if (v.tool) reply.tools.push(v);
          if (v.result && reply.tools.length)
            reply.tools[reply.tools.length - 1].result = v.result;
          if (v.rationale) reply.rationale = v.rationale;
          if (v.text) reply.body += v.text;
          if (v.notice) reply.notice = v.notice;
          if (v.dishes) reply.dishes = v.dishes;
          if (v.preview) reply.preview = v.preview;
          update();
        }
      }
      await refresh();
      if (voice && window.speechSynthesis)
        speechSynthesis.speak(new SpeechSynthesisUtterance(reply.body));
    });
    wait(false);
  }
  function tool(name: string, args: any) {
    guard(async () => {
      await ready();
      await api("tools/" + name, args);
      await refresh();
      if (innerWidth < 850 && name !== "cancel_order") open("Cart");
    });
  }
  function mic() {
    const Speech =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition;
    if (!Speech)
      return err("Voice input requires a browser with speech recognition.");
    const rec = new Speech();
    rec.lang = "en-IN";
    rec.onresult = (e: any) => input(e.results[0][0].transcript);
    rec.onerror = () =>
      err("Check microphone permission or type your request.");
    rec.onend = () => hearing(false);
    rec.start();
    hearing(true);
  }
  function save(e: any) {
    e.preventDefault();
    const data: any = Object.fromEntries(new FormData(e.currentTarget));
    data.allergens = new FormData(e.currentTarget).getAll("allergens");
    data.budget = Number(data.budget) || 500;
    if (!data.address) delete data.address;
    guard(async () => {
      if (modal === "Preferences") {
        await ready();
        await api("profile", data, "PUT");
      } else
        await api("auth/" + (modal === "Sign in" ? "login" : "signup"), data);
      await refresh(true);
      open("");
    });
  }
  const cart = (
    <>
      <div className="row">
        <h2>Your cart</h2>
        <span className="badge">{c.items.length}</span>
      </div>
      {!c.items.length ? (
        <div className="empty">
          <div className="bag">
            <ShoppingBag size={49} strokeWidth={1.6} />
            <Sparkles size={19} />
          </div>
          <b>Your cart is empty</b>
          <p>
            Tell Genie what you’re craving
            <br /> to start your order.
          </p>
        </div>
      ) : (
        <>
          {c.items.map((d: any) => (
            <div className="line" key={d.id}>
              <small>{d.restaurant}</small>
              <b>{d.name}</b>
              <div className="row">
                <div className="step">
                  <button
                    disabled={busy}
                    onClick={() =>
                      tool("edit_cart", {
                        dish_id: d.id,
                        quantity: d.quantity - 1,
                      })
                    }
                  >
                    <Minus size={14} />
                  </button>
                  {d.quantity}
                  <button
                    disabled={busy}
                    onClick={() =>
                      tool("edit_cart", {
                        dish_id: d.id,
                        quantity: d.quantity + 1,
                      })
                    }
                  >
                    <Plus size={14} />
                  </button>
                </div>
                ₹{d.price * d.quantity}
              </div>
            </div>
          ))}
          <div className="row total">
            <b>Total</b>
            <b>₹{c.total}</b>
          </div>
          <p>Estimated delivery · {c.eta_minutes} min</p>
          <button
            className="primary"
            disabled={busy}
            onClick={() => send(me.pending ? "Yes" : "Preview")}
          >
            {me.pending
              ? me.pending.second
                ? "Confirm again"
                : "Confirm order"
              : "Review order"}{" "}
            · ₹{c.total}
          </button>
          {me.pending && (
            <button className="wide" onClick={() => send("Cancel preview")}>
              Cancel preview
            </button>
          )}
        </>
      )}
      <div className="prefs">
        <div className="row">
          <b>
            <ShieldCheck size={17} /> Your preferences
          </b>
          <button onClick={() => open("Preferences")}>Edit</button>
        </div>
        <p>
          {p.diet === "veg" ? "Vegetarian" : p.diet} · ₹{p.budget} budget
        </p>
        <small>
          {p.allergens.length
            ? "Avoid " + p.allergens.join(", ")
            : "No allergies saved"}
        </small>
        {me.avoid?.length > 0 && (
          <small> · This chat also avoids {me.avoid.join(", ")}</small>
        )}
      </div>
    </>
  );
  const tracking = active && (
    <div className="tracking">
      <Clock3 size={17} /> {active.status.replaceAll("_", " ")} · ₹
      {active.total} <button onClick={() => open("Orders")}>Details</button>
    </div>
  );
  return (
    <>
      <header>
        <div className="brand">
          <Logo />
          twiggy
        </div>
        <button className="loc" onClick={() => open("Preferences")}>
          <MapPin size={17} />
          {p.city}
          <ChevronDown size={15} />
        </button>
        <div className="fill" />
        <button title="Order history" onClick={() => open("Orders")}>
          <History size={19} />
          <span>Orders</span>
        </button>
        <button className="mobile" onClick={() => open("Cart")}>
          <ShoppingBag size={19} />
          {c.items.length}
        </button>
        <button
          className="account"
          onClick={() => open(me.guest === false ? "Preferences" : "Sign in")}
        >
          <UserRound size={17} />
          {me.guest === false ? "Profile" : "Sign in"}
        </button>
      </header>
      <main>
        <section>
          <nav>
            <b>
              <Sparkles size={18} /> Genie
            </b>
            <small>
              {me.claude
                ? "Claude"
                : me.guest == null
                  ? "Food assistant"
                  : "Local search"}
            </small>
            <div className="fill" />
            {chat.length > 0 && (
              <button
                disabled={busy}
                title="New conversation"
                onClick={() =>
                  guard(async () => {
                    await api("reset-chat", {});
                    messages([]);
                    await refresh();
                  })
                }
              >
                <MessageCirclePlus size={19} />
              </button>
            )}
            <button
              title="Read replies aloud"
              onClick={() => {
                sound(!voice);
                if (voice) window.speechSynthesis?.cancel();
              }}
            >
              {voice ? <Volume2 size={18} /> : <VolumeX size={18} />}
            </button>
          </nav>
          <article>
            {!chat.length ? (
              <div className="welcome">
                <div className="sun">✳︎</div>
                <h1>
                  What are you <em>craving?</em>
                </h1>
                <p>I’m Genie. Tell me your mood, budget, or favourite dish.</p>
                <div className="grid">
                  {cats.slice(0, 4).map((name, i) => (
                    <button
                      key={name}
                      onClick={() => send("Show me " + name + " options")}
                    >
                      <Food index={i} />
                      <b>
                        {name}
                        <ArrowUpRight size={16} />
                      </b>
                    </button>
                  ))}
                </div>
                <div className="pills">
                  {[
                    "Spicy under ₹300",
                    "A light lunch",
                    "Dessert under ₹150",
                  ].map((v, i) => (
                    <button key={v} onClick={() => send(v)}>
                      {i === 0 ? (
                        <Flame size={16} />
                      ) : i === 1 ? (
                        <Leaf size={16} />
                      ) : (
                        <Star size={16} />
                      )}
                      {v}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              chat.map((m, i) => (
                <div className="turn" key={i}>
                  {m.q && <div className="question">{m.q}</div>}
                  <b className="gen">
                    <Sparkles size={16} /> Genie
                  </b>
                  <Trace tools={m.tools} />
                  {m.notice && <small>{m.notice}</small>}
                  <div className="body">
                    {m.body || (busy ? "Checking…" : "")}
                  </div>
                  {m.rationale && (
                    <div className="match">
                      <Check size={15} />
                      <span>{m.rationale}</span>
                    </div>
                  )}
                  {m.dishes?.map((d, index) => (
                    <div className="dish" key={d.id}>
                      <div className="fill">
                        <b>
                          {index + 1}. {d.name} · ₹{d.price}
                        </b>
                        <p>
                          {d.restaurant} · ★ {d.rating} · {d.eta_minutes} min
                        </p>
                        <small>
                          Spice {d.spice_level}/5 · {d.veg_type} ·{" "}
                          {d.allergens.join(", ") || "No listed allergens"}
                        </small>
                      </div>
                      <button
                        disabled={busy}
                        onClick={() => tool("add_to_cart", { dish_id: d.id })}
                      >
                        <Plus size={16} /> Add
                      </button>
                    </div>
                  ))}
                  {m.preview && (
                    <div className="preview">
                      <b>Review · ₹{m.preview.total}</b>
                      {m.preview.items.map((d: any) => (
                        <p key={d.id}>
                          {d.quantity} × {d.name} · {d.restaurant}
                        </p>
                      ))}
                      {m.preview.confirmation_id ===
                        me.pending?.confirmation_id && (
                        <button
                          disabled={busy}
                          className="primary"
                          onClick={() => send("Yes")}
                        >
                          {me.pending.second
                            ? "Confirm again"
                            : "Confirm order"}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
            <div ref={end} />
          </article>
          <footer>
            {tracking}
            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                send(text);
              }}
            >
              <input
                aria-label="Message Genie"
                ref={entry}
                value={text}
                onChange={(e) => input(e.target.value)}
                maxLength={800}
                placeholder={
                  listen ? "Listening…" : "Ask Genie for anything to eat…"
                }
              />
              <button type="button" title="Voice input" onClick={mic}>
                <Mic size={20} />
              </button>
              <button aria-label="Send" disabled={busy} className="go">
                <ArrowUp size={22} />
              </button>
            </form>
            <small>
              Simulated orders · Check listed allergens before confirming.
            </small>
          </footer>
        </section>
        <aside>{cart}</aside>
      </main>
      {modal && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) open("");
          }}
        >
          <div className="modal">
            <div className="row">
              <h2>{modal === "Cart" ? "" : modal}</h2>
              <button onClick={() => open("")}>
                <X />
              </button>
            </div>
            {modal === "Cart" ? (
              cart
            ) : modal === "Orders" ? (
              <>
                {!me.orders.length && <p>No orders yet.</p>}
                {me.orders.map((o: any) => (
                  <div key={o.order_id} className="line">
                    <b>
                      {o.status.replaceAll("_", " ")} · ₹{o.total}
                    </b>
                    <p>
                      {o.items
                        .map((d: any) => d.quantity + " × " + d.name)
                        .join(", ")}
                    </p>
                    <small>{new Date(o.placed_at).toLocaleString()}</small>
                    {["PLACED", "ACCEPTED"].includes(o.status) && (
                      <button
                        onClick={() =>
                          tool("cancel_order", { order_id: o.order_id })
                        }
                      >
                        Cancel order
                      </button>
                    )}
                  </div>
                ))}
              </>
            ) : (
              <form className="settings" onSubmit={save}>
                {modal !== "Preferences" && (
                  <>
                    <input
                      required
                      name="email"
                      type="email"
                      placeholder="Email"
                    />
                    <input
                      name="password"
                      required
                      type="password"
                      minLength={10}
                      placeholder="Password (10+ characters)"
                    />
                  </>
                )}
                {modal !== "Sign in" && (
                  <>
                    <label>
                      Delivery city
                      <select name="city" defaultValue={p.city}>
                        {[
                          "Bengaluru",
                          "Mumbai",
                          "Delhi",
                          "Hyderabad",
                          "Chennai",
                          "Pune",
                        ].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <input
                      name="address"
                      maxLength={200}
                      defaultValue={p.address}
                      placeholder="Delivery address (city centre if empty)"
                    />
                    <label>
                      Diet
                      <select name="diet" defaultValue={p.diet}>
                        {["veg", "jain", "eggetarian", "nonveg"].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Order limit ₹
                      <input
                        name="budget"
                        type="number"
                        min={1}
                        max={100000}
                        defaultValue={p.budget}
                        required
                      />
                    </label>
                    <b>Allergens to avoid</b>
                    <div className="checks">
                      {[
                        "peanut",
                        "gluten",
                        "tree_nut",
                        "soy",
                        "egg",
                        "shellfish",
                        "dairy",
                      ].map((a) => (
                        <label key={a}>
                          <input
                            type="checkbox"
                            name="allergens"
                            value={a}
                            defaultChecked={p.allergens.includes(a)}
                          />
                          {a.replace("_", " ")}
                        </label>
                      ))}
                    </div>
                    {c.items.length > 0 && (
                      <small>
                        Saving preferences or switching accounts resets this
                        cart view.
                      </small>
                    )}
                  </>
                )}
                <button className="primary">
                  {modal === "Preferences" ? "Save preferences" : modal}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (modal === "Preferences" && me.guest === false)
                      guard(async () => {
                        await api("logout", {});
                        location.reload();
                      });
                    else
                      open(modal === "Sign in" ? "Create account" : "Sign in");
                  }}
                >
                  {modal === "Sign in"
                    ? "Create account"
                    : modal === "Preferences" && me.guest === false
                      ? "Sign out"
                      : "Sign in"}
                </button>
              </form>
            )}
          </div>
        </div>
      )}
      {error && (
        <button className="error" onClick={() => err("")}>
          {error} <X size={16} />
        </button>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
