# Decisions and failures

Significant changes, newest first: what was found, what changed and why.

## 2026-12-27 · Fixes from the first check of the live site

- **Order tracking could freeze.** During one live order the page still showed ACCEPTED after PREPARING was due. The server stream was correct, and a second live order updated on time. The page reopened its stream at every status change, and browsers do not retry a stream that gets an error response. Making one reopen fail reproduced a permanent freeze, so this is the likely cause, though the original event was not captured. The page now keeps one stream per order and retries after an error. With the first two connections forced to fail, it recovered and showed every status.
- **A vague reply accepted a suggestion.** After Genie suggested a dish, "something nice" was read by the model as a yes and the dish went into the cart. No order was placed. Vague phrases now always get the clarifying question and drop the old suggestion.

## 2026-12-27 · Close the HTTP and session gaps

Each fault was reproduced by a failing test before it was fixed.

- **The login and chat limits could be bypassed.** The limiter compared paths exactly, while Express ignores letter case and a trailing slash. `/api/AUTH/login` therefore had the general limit of 3,000 requests a minute instead of 40. Requests are now counted per client in three groups: chat, account and everything else. Login and sign-up share one allowance.
- **A guest session could replace a signed-in one.** If a user acted before the page had loaded their account, the page asked for a guest and the server overwrote the session cookie. The server now keeps any session that still works. The fix is on the server so that no client can cause it. A browser check with a delayed account load confirmed it.
- **A missing body or `Origin: null` returned a 500.** They now return 400 and 403.
- **Zod moved from 3 to 4** to clear a high-severity advisory about memory use. The 32 KB body limit already reduced the exposure. The published MCP schemas were compared before and after: version 4 writes field definitions out in full instead of using `$ref` and omits `additionalProperties: false` on inputs. Names, types and limits are the same.

Known limit: counters live in each server process, so several instances on Vercel each allow the full amount. A shared store would be needed for a strict limit.

## 2026-12-27 · Rework how the agent reads messages

### Result

Single local runs with Claude.

| Set | Before | After |
|---|---:|---:|
| 40 supplied intents | 35 | 38 |
| First 28 scenarios | 12 | 28 |
| 20 held-out scenarios | not run | 19 |
| Constraint violations | 0 | 0 |

The held-out conversations were written after the new rules and before the first run. That first run, without a model, passed 17 of 20. They then guided fixes, so later scores on them are no longer independent.

### Decisions

- **Code decides what spends or cancels; the model only interprets.** A model can misread a message, and a wrong order costs the user money. An unusual approval therefore gets "say yes to place this order" instead of an order. The cost is one extra turn.
- **Rules run before the model.** Clear messages need no model call, which is faster, free and repeatable.
- **Allergies stated in chat are enforced in the commerce layer.** Passing them only as search filters meant any other path to the cart could miss them.
- **Substitutes are offered, never added.** Diet, allergens, time and spice are never relaxed to find one.
- **The official Anthropic SDK replaces two hand-written requests.** It adds one retry and typed errors. The model is unchanged.
- **MCP contract.** Tool names and existing arguments are unchanged. search_restaurants and get_menu gain an optional non_veg filter, and search_restaurants an optional per_restaurant count.

### Failures found on the way

- **A yes to the wrong question placed an order.** After a preview, "make it two" could exceed the budget and lead to a different question, while the first preview stayed valid. "Yes" then ordered it. A preview is now dropped unless the turn ends by asking for approval. Manual conversations found this; the evals had not.
- **"I'm vegan" was offered a dairy dessert.** The word was expanded to allergen tags, and a later rule rewrote the tags so they no longer matched. The held-out set caught it.
- **"Masala dosa" could return paneer butter masala** from a restaurant with dosa in its name. Dishes whose own name matches now come first.
- **A test failure that was not the bug.** Three new tests failed in about 10 ms each. The cause was the chat rate limit, not the fault being tested. The suites now use several servers, and the fix was checked by turning it off and on again.
- **Tests wrote to the developer's database.** `npm test` now always uses memory.

## 2026-12-27 · Measure before fixing

No application code changed in this step. It adds the tests and evals that the fixes will be judged against.

### Baseline

All runs were local, against an in-memory database, with `claude-haiku-4-5-20251001` where a model was used. Each is a single run, so model results can vary.

| Set | Mode | Passed | Violations | Mean time per task | API cost |
|---|---|---:|---:|---:|---:|
| 40 supplied intents | no model | 35 / 40 | 0 | 0.1 s | $0 |
| 40 supplied intents | Claude | 35 / 40 | 0 | 1.4 s | $0.064 |
| 28 project scenarios | Claude | 12 / 28 | 0 | 2.6 s | $0.082 |

The same five supplied intents fail in both modes: 5, 15, 20, 29 and 34. The catalogue has no open match for any of them.

### What the baseline showed

- **The supplied set hid the main weakness.** The eval approved orders with "Add it" and "Yes", two of the exact phrases the code accepts. Reworded approvals failed every time.
- **A reworded approval can double an order.** After a preview, "yes, place the order" was read as a new search. With Claude enabled it added the same dosa again and the total went from ₹272 to ₹544. Nothing was placed, because checkout still needs a confirmation ID and a recognised yes.
- **Rules run before and after the model, and override it.** For "in under 30 minutes" the price pattern also matches, so the search is limited to dishes under ₹30 whatever Claude returns.
- **One bad field discards the whole plan.** Asked to "please cancel my order", Claude replied with a question longer than the 150-character limit. Validation rejected the plan and the user was told Claude was unavailable.
- **Filler words become search terms.** For "something under 250 rupees within 40 minutes" Claude sent `query: "any"`, which matches no dish.

### Changes

- `tests/scenarios.json` holds 28 conversations: reworded approvals, refusals that must not count as approval, allergen lists, negation, time against price, tracking, cancellation and an injected restaurant. The tests replay them without a model and the eval replays them with one, so both use the same expectations.
- `tests/robustness.test.ts` covers awkward model output, using a stub that costs nothing, and HTTP edge cases.
- Known failures are marked `todo` with their cause. They run and report on every `npm test` without failing it. The marker is removed with the fix.
- `npm run eval` accepts `--set scenarios`, `--concurrency` and `--out`, and reports median and 95th percentile time. Grading of the supplied intents is unchanged, so scores stay comparable.

### Budget rule

The brief's token profile includes a budget and its hidden tests include budget traps, so the profile budget stays a hard limit on the server. The second approval above ₹2,000 therefore applies only when the budget allows such an order. ₹500 is this project's default when a profile gives no budget.
