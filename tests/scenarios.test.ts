import test from "node:test";
import assert from "node:assert/strict";
import { boot } from "./harness.ts";
import { replay, scenarios } from "./scenarios.ts";

// Keep this suite free and repeatable: it covers the parser, not the model.
delete process.env.ANTHROPIC_API_KEY;
// The whole set sends more chats per minute than one server allows.
const servers = [await boot(3125), await boot(3127), await boot(3128)];

for (const [i, s] of scenarios.entries())
  test(s.id, { todo: s.knownIssue }, async () => {
    const { failures, violations } = await replay(
      servers[i % servers.length].request,
      s,
    );
    assert.deepEqual([...violations, ...failures], []);
  });
