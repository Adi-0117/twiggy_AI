# Decisions and failures

Significant changes, newest first: what was found, what changed and why.

## 2026-12-27 · Live evaluation findings

- A two-item cart exposed an ambiguous edit. Claude doubled both lines for “make it two” and a subsequent “yes” placed the simulated order. Genie now asks for the dish, invalidates the previous preview and keeps asking if the reply only says yes.
- Some searches returned dishes that fit a budget once but exceeded it for two portions. A single-dish search now divides the total limit by the requested quantity before retrieving candidates. Checkout still verifies the entire cart.
- A new quantity without a dish or a cart should prompt one clarification. A side question about an unchanged preview can return to checkout with an explicit question. A budget conflict can resume when the user provides a new limit within the profile budget.

## 2026-12-27 · Multi-turn ordering

The previous planner reduced a request to one intent. When a user asked for all three recommendations, the fallback repeated the first suggestion. The conversation now retains the displayed order and Claude can inspect tool results before deciding what to do next. In the Delhi regression, the three dishes cost ₹773 across two restaurants on a ₹500 budget. Both follow-up phrasings must explain the conflict and leave the cart untouched.

A live test also exposed a proposed removal when two portions exceeded a new budget. Quantity-only edits now preserve the requested line and count. Tests include a deliberately wrong model tool call and a valid two-dish order followed by approval.

## 2026-12-27 · Checkout, conversations and stricter grading

- A question containing a new allergy could preserve a conflicting preview. Process explicit exclusions first, remove conflicts and invalidate the old approval. Keep the original question intent even when removal empties the cart.
- “Make it two under 300” could carry forward a larger limit. Edits now apply the new limits and the commerce engine checks them again at preview and placement.
- “Should I cancel my order?” cancelled the latest order. Only direct cancellation phrases can call the tool. Advice and hypothetical questions leave it in place.
- The profile accepted a 200-character address but the tool output stopped at 100. Sharing one schema prevents an output validation failure after checkout.
- A stale browser tab could approve another tab’s cart. Browser approval includes the preview ID and the high-value approval stage.
- A category miss could produce an unrelated bestseller. Fallback searches use related dish terms or the same cuisine. The evaluator now distinguishes exact fulfilment, clarification, alternatives and refusals. A substitute counts only where the expectation allows it. Historical scores below used the earlier grader.
- Order rows now have a database uniqueness constraint on the confirmation. Tests on both databases force a duplicate insert and verify that even the accompanying account update rolls back.

## 2026-12-27 · Follow a conversation, not just a request

### What was wrong

Twenty unscripted conversations showed that Genie handled a first request well and then lost the thread. "Something cheaper", "the second one", "how long will it take?" and "thanks" mostly got "What kind of food would you like?". The scenarios had missed this because most of them began with a clear request. The code never recorded which dishes it had shown or what it had just said, so the model could not help either.

### Decisions

- **Remember what is on screen and the last three exchanges.** Follow-ups are resolved against the dishes the user can see, and earlier limits carry over unless replaced.
- **Common follow-ups are rules; the model handles the rest.** Cheaper, faster, another option, the second one, compare, why, price and time work without a model call.
- **A side question never loses the order.** Genie answers and repeats the open question, so "yes" still refers to the last thing asked.
- **The model may write one friendly sentence, and code checks it.** It is dropped if it contains a number or mentions prices, order status, allergens or health effects. Every fact comes from the catalogue. The cost is that some harmless sentences are dropped too.
- **The model alone still cannot place or cancel an order.** It now also cannot replace a cart or add a dish it picked from the list. Both lead to a question.
- **Several dishes in one message** are matched to one restaurant that sells them all. If none does, Genie says so and offers the first.

### Failures found on the way

- **"Make it two" hit a dead end.** Above the user's own limit, Genie told them to start a new search. It now asks for a new limit and continues.
- **"Not in the mood for sweets" was saved as a dairy allergy.** The model guessed it, and a prompt instruction did not stop it reliably. An allergen that only the model found is now saved for the chat only if the message sounds like an allergy. Otherwise it applies to that one search.
- **"Please cancel my order" stopped cancelling** while "actually cancel that" was being added. An existing scenario caught it.
- **"Ship it" replaced a cart** because the model read it as approval of a new one. No order was placed. This led to the rule above.
- **Not explained: a test server stopped once,** and a second run lost its connection. Neither happened again in nine parallel server checks and more than five full suite runs. The test harness now reports the exit code.

### Result

| Conversations | Model | First run | After fixes |
|---|---|---:|---:|
| 10 held out (h2) | none | 4 | 9 |
| 10 held out (h3) | none | 7 | 10 |
| 10 held out (h3) | Haiku 5.5 | 8 | 10 |
| All 85 | Haiku 5.5 | not applicable | 85 |

No run had a constraint violation. Haiku 4.5 passed the 20 held-out conversations after the fixes. Haiku 5.5 matched it at about a tenth of the cost, but the default is unchanged until that is decided.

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
