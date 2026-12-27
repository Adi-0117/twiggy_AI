// Only run against a disposable test database. No .env is loaded.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import postgres from "postgres";
if (process.env.DATABASE_URL)
  throw Error("Use TEST_DATABASE_URL for an isolated PostgreSQL test.");
const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
else if (!process.env.DB_FILE)
  throw Error("Pass an empty SQLite test file via DB_FILE.");
const { account, register, change, closeStore } =
  await import("../src/store.ts");
const { run } = await import("../src/commerce.ts");
const sql = url ? postgres(url, { max: 1 }) : null;
const db = url ? null : new DatabaseSync(process.env.DB_FILE!);
const query = async (q: string, ...args: string[]) =>
  sql
    ? sql.unsafe(q, args)
    : db!.prepare(q.replace(/\$\d+/g, "?")).all(...args);
try {
  const { token } = await register({ city: "Bengaluru", diet: "veg" }, true);
  const { id } = await account(token);
  await run(token, "add_to_cart", { dish_id: "D0001" });
  const { confirmation_id } = await run(token, "preview_order", {});
  const orders = await Promise.all(
    Array.from({ length: 3 }, () =>
      run(token, "place_order", { confirmation_id }),
    ),
  );
  assert.equal(new Set(orders.map((o) => o.order_id)).size, 1);
  const first = orders[0];
  assert.equal((await account(token)).state.orders.length, 1);
  await assert.rejects(
    change(token, (s) => {
      s.profile.budget = 1;
      s.orders.push({ ...s.orders[0], order_id: "duplicate-" + id });
    }),
    /unique|duplicate/i,
  );
  assert.equal((await account(token)).state.profile.budget, 500);
  await run(token, "cancel_order", { order_id: first.order_id });
  assert.equal(
    (await run(token, "track_order", { order_id: first.order_id })).status,
    "CANCELLED",
  );
  const legacy = await register({ city: "Bengaluru", diet: "veg" }, true);
  const old = await account(legacy.token);
  old.state.orders = [{ ...first, order_id: old.id, confirmation_id: old.id }];
  await query(
    "UPDATE accounts SET state=$1 WHERE id=$2",
    JSON.stringify(old.state),
    old.id,
  );
  await change(legacy.token, (s) => s.revision++);
  const migrated = await account(legacy.token);
  assert(!migrated.legacy);
  assert.equal(migrated.state.orders.length, 1);
  assert.equal(
    (await run(legacy.token, "place_order", { confirmation_id: old.id }))
      .order_id,
    old.id,
  );
  console.log(
    (url ? "PostgreSQL" : "SQLite") +
      " checkout, rollback, cancellation, legacy migration and retry passed",
  );
} finally {
  await sql?.end();
  db?.close();
  // Imported store owns a separate Postgres client.
  await closeStore();
}
