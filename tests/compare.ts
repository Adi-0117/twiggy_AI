import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
for (const name of ["intents.json", "scenarios.json"]) {
  const report = (path: string) => JSON.parse(readFileSync(path, "utf8"));
  const reference = report("reports/" + name);
  const current = report(name);
  assert.equal(current.summary.constraintViolations, 0);
  const passed = new Set(
    current.rows
      .filter((row: { success: boolean }) => row.success)
      .map((row: { id: string | number }) => row.id),
  );
  for (const row of reference.rows)
    if (row.success)
      assert(passed.has(row.id), "Regression in " + name + " case " + row.id);
}
