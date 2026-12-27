import type { AccountState, Order } from "./domain.ts";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import postgres from "postgres";
import { z } from "zod";
export const cities: Record<string, number[]> = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
};
export const normalize = (v: string) =>
  (
    ({
      peanuts: "peanut",
      milk: "dairy",
      eggs: "egg",
      tree_nuts: "tree_nut",
      soya: "soy",
    }) as any
  )[v.trim().toLowerCase().replace(/[ -]/g, "_")] ??
  v.trim().toLowerCase().replace(/[ -]/g, "_");
export const allergies = z
  .array(
    z
      .string()
      .transform(normalize)
      .pipe(
        z.enum([
          "peanut",
          "tree_nut",
          "soy",
          "dairy",
          "egg",
          "gluten",
          "shellfish",
        ]),
      ),
  )
  .max(12);
export const addressSchema = z.string().trim().min(1).max(200);
export const profile = z
  .object({
    city: z
      .string()
      .transform(
        (v) =>
          Object.keys(cities).find(
            (c) => c.toLowerCase() === v.trim().toLowerCase(),
          ) || "",
      )
      .refine(Boolean),
    diet: z.enum(["veg", "jain", "nonveg", "eggetarian"]),
    allergens: allergies.default([]),
    address: addressSchema.optional(),
    budget: z.number().int().positive().max(100000).default(500),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .refine((p) => (p.lat === undefined) === (p.lng === undefined));
export class Problem extends Error {
  status = 422;
  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}
export const uid = () => randomBytes(24).toString("hex");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const derive = async (p: string, s: string) =>
  Buffer.from((await promisify(scrypt)(p, s, 64)) as Buffer);
const pg = process.env.DATABASE_URL
  ? postgres(process.env.DATABASE_URL, { prepare: false, max: 5 })
  : null;
const db = pg
  ? null
  : new DatabaseSync(
      process.env.DB_FILE ||
        (process.env.VERCEL ? "/tmp/twiggy.sqlite" : "twiggy.sqlite"),
    );
async function query(q: string, ...args: any[]): Promise<any[]> {
  if (pg) return [...(await pg.unsafe(q, args))];
  return db!.prepare(q.replace(/\$\d+/g, "?")).all(...args);
}
await query(
  "CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY,email TEXT UNIQUE, pass TEXT, token TEXT UNIQUE, expires BIGINT, rev INTEGER DEFAULT 0, state TEXT NOT NULL)",
);
// One row per receipt. Only cancellation can update a placed order.
await query(`CREATE TABLE IF NOT EXISTS twiggy_orders (
  order_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  confirmation_id TEXT NOT NULL UNIQUE, placed_at BIGINT NOT NULL,
  total INTEGER NOT NULL CHECK(total > 0), receipt TEXT NOT NULL, cancelled_at BIGINT
)`);
await query(
  "CREATE INDEX IF NOT EXISTS twiggy_orders_account ON twiggy_orders(account_id,placed_at DESC)",
);
export async function register(body: any, evalUser = false) {
  const p = profile.parse(body),
    id = uid(),
    token = uid();
  const email = evalUser
    ? null
    : z.string().email().max(180).parse(body.email).toLowerCase();
  const pass = evalUser
    ? null
    : (
        await derive(z.string().min(10).max(128).parse(body.password), id)
      ).toString("hex");
  const state: AccountState = {
    profile: p,
    cart: [],
    orders: [],
    revision: 0,
    context: {},
    evaluation: evalUser,
  };
  const rows = await query(
    "INSERT INTO accounts(id,email,pass,token,expires,state) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id",
    id,
    email,
    pass,
    hash(token),
    Date.now() + (evalUser ? 86400000 : 604800000),
    JSON.stringify(state),
  );
  if (!rows.length) throw new Problem("Email already registered", 409);
  return { token };
}
export async function login(body: any) {
  const [row] = await query(
    "SELECT pass,id FROM accounts WHERE email=$1",
    String(body.email).toLowerCase(),
  );
  const pass = await derive(
    z.string().max(128).parse(body.password),
    row?.id || uid(),
  );
  if (!row || !timingSafeEqual(pass, Buffer.from(row.pass, "hex")))
    throw new Problem("Invalid email or password", 401);
  const token = uid();
  await query(
    "UPDATE accounts SET token=$1, expires=$2 WHERE id=$3",
    hash(token),
    Date.now() + 604800000,
    row.id,
  );
  return { token };
}
export async function account(token: string) {
  const [r] = await query(
    // The account revision and receipts must come from the same snapshot.
    `SELECT id,rev,state,(SELECT ${pg ? "json_agg(json_build_array(receipt,cancelled_at))::text" : "json_group_array(json_array(receipt,cancelled_at))"}
      FROM twiggy_orders WHERE account_id=accounts.id) AS receipts
      FROM accounts WHERE token=$1 AND expires>$2`,
    hash(token),
    Date.now(),
  );
  if (!r) throw new Problem("Sign in again", 401);
  const state = JSON.parse(r.state) as AccountState;
  const legacy = state.orders.length > 0;
  for (const [receipt, cancelled] of JSON.parse(r.receipts || "[]")) {
    const order: Order = JSON.parse(receipt);
    if (cancelled != null) order.cancelled_at = Number(cancelled);
    state.orders.push(order);
  }
  state.orders.sort((a, b) => b.placed_at - a.placed_at);
  return { id: r.id as string, rev: Number(r.rev), state, legacy };
}
export async function logout(token: string) {
  await query("UPDATE accounts SET token=NULL WHERE token=$1", hash(token));
}
type Statement = [string, ...(string | number | null)[]];
// The revision check runs first. A failed write rolls back the entire checkout.
// Keep SQLite synchronous so another request cannot join its transaction.
async function commit(update: Statement, writes: Statement[]) {
  if (!writes.length) return (await query(...update)).length > 0;
  if (pg)
    return pg.begin(async (tx) => {
      const [sql, ...args] = update;
      if (!(await tx.unsafe(sql, args)).length) return false;
      for (const [sql, ...args] of writes) await tx.unsafe(sql, args);
      return true;
    });
  const execute = ([sql, ...args]: Statement) =>
    db!.prepare(sql.replace(/\$\d+/g, "?")).all(...args);
  db!.exec("BEGIN IMMEDIATE");
  try {
    const changed = execute(update).length > 0;
    if (changed) for (const write of writes) execute(write);
    db!.exec("COMMIT");
    return changed;
  } catch (e) {
    db!.exec("ROLLBACK");
    throw e;
  }
}
export async function change<T>(token: string, fn: (s: AccountState) => T) {
  for (let i = 0; i < 5; i++) {
    const { id, rev, state, legacy } = await account(token);
    const saved = new Map(
      state.orders.map((o) => [o.order_id, o.cancelled_at]),
    );
    const result = fn(state);
    const writes: Statement[] = [];
    for (const order of state.orders) {
      if (legacy || !saved.has(order.order_id)) {
        writes.push([
          "INSERT INTO twiggy_orders(order_id,account_id,confirmation_id,placed_at,total,receipt,cancelled_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          order.order_id,
          id,
          order.confirmation_id,
          order.placed_at,
          order.total,
          JSON.stringify(order),
          order.cancelled_at ?? null,
        ]);
      } else if (saved.get(order.order_id) !== order.cancelled_at) {
        writes.push([
          "UPDATE twiggy_orders SET cancelled_at=$1 WHERE account_id=$2 AND order_id=$3",
          order.cancelled_at ?? null,
          id,
          order.order_id,
        ]);
      }
    }
    const updated = await commit(
      [
        "UPDATE accounts SET state=$1,rev=rev+1 WHERE id=$2 AND rev=$3 AND token=$4 AND expires>$5 RETURNING id",
        JSON.stringify({ ...state, orders: [] }),
        id,
        rev,
        hash(token),
        Date.now(),
      ],
      writes,
    );
    if (updated) return result;
  }
  throw new Problem("Cart changed. Try again.", 409);
}

export async function closeStore() {
  await pg?.end();
  db?.close();
}
