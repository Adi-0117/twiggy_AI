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
    address: z.string().trim().min(1).max(200).optional(),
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
  const state = {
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
    "SELECT id,rev,state FROM accounts WHERE token=$1 AND expires>$2",
    hash(token),
    Date.now(),
  );
  if (!r) throw new Problem("Sign in again", 401);
  return { ...r, state: JSON.parse(r.state) };
}
export async function logout(token: string) {
  await query("UPDATE accounts SET token=NULL WHERE token=$1", hash(token));
}
export async function change(token: string, fn: (s: any) => any) {
  for (let i = 0; i < 5; i++) {
    const { id, rev, state } = await account(token);
    const result = fn(state);
    const rows = await query(
      "UPDATE accounts SET state=$1,rev=rev+1 WHERE id=$2 AND rev=$3 AND token=$4 RETURNING id",
      JSON.stringify(state),
      id,
      rev,
      hash(token),
    );
    if (rows.length) return result;
  }
  throw new Problem("Cart changed. Try again.", 409);
}
