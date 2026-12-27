# Twiggy architecture

One TypeScript repository contains the React app, the Express commerce API, the Genie agent and the MCP server. Each has a separate interface. A single deployment keeps the number of services small.

```mermaid
flowchart TD
    UI[React chat] --> A[Genie workflow]
    UI --> R[Commerce HTTP routes]
    A --> L[Claude planner and ranker]
    A --> C[MCP client]
    C --> M[Registered tools]
    E[External MCP hosts] -->|Streamable HTTP| M
    M --> B[Commerce operations]
    R --> B
    B --> D[(Account state)]
    B --> F[Read-only catalogue]
```

## Walk one request

1. The browser sends a user message to POST /api/chat. Express validates the account cookie or evaluation bearer token. The response is a stream of newline-delimited JSON events. The UI renders tool calls, dish cards, text and previews. It never renders catalogue HTML.
2. Rules in `src/language.ts` read the message first and settle clear approvals, refusals, tracking, cancellation, cart edits and common follow-ups such as "something cheaper" or "the second one". For open wording, Claude calls plan_turn to name the intent and extract constraints. It sees the cart, the dishes on screen and the last three exchanges. Explicit price, diet, quantity, ETA and allergen words override the model. Each model field is validated separately, so one bad value does not discard the rest. With no key or a provider failure, the rules handle common requests. They cannot understand every phrase.
3. The official MCP client requests view_cart and search_restaurants. Local execution uses HTTP. On Vercel, the SDK's linked in-process transports call the same server factory and authenticated tool handlers without a second serverless invocation. External hosts always use /mcp.
4. The commerce engine loads the immutable catalogue from JSON, preserving the supplied IDs. It drops restaurant descriptions before any search. Filtering precedes ranking. Claude may select a candidate ID from the shortlist. An unknown ID triggers rating-based fallback. Prices, availability and allergy checks remain under server control.
5. A recommendation can be added or an explicit order request can prepare a cart. Genie shows the resulting items and price. A subsequent affirmative turn can redeem the stored preview. For totals above ₹2,000 the first approval only advances to another prompt. The next approval submits extra_confirmed.
6. The server validates the current snapshot and writes the order, consumption record and empty cart atomically. An SSE connection reports changes in the most recent order. On reconnect it recalculates the current state from the saved schedule.

### Ask or act

Genie is a workflow, not a free-running agent: code chooses every tool, and Claude interprets wording and ranks a shortlist.

- **Placing or cancelling an order** needs words the rules recognise. An approval must consist only of approval words, so "yes but make it two" is not one. If only the model thinks the user approved or wants to cancel, Genie asks.
- **A yes answers the latest question.** If a turn ends with any question other than "place this order?", the earlier preview is dropped.
- **Adding to the cart** needs an instruction and an exact match. A substitute is always offered, never added.
- **A follow-up** adjusts the previous request and keeps its other limits. A side question is answered, then the open question is repeated.
- **Friendly wording from the model** is limited to one sentence and dropped if it states a number, price, order status, allergen or health effect.
- **Nothing to go on** gets one clarifying question. If the user then says "you choose", Genie suggests something.
- **Allergies stated in chat** are stored on the account until a new conversation starts, and every tool enforces them like saved ones. Conflicting cart items are removed and named.

## Data and concurrency

The catalogue has 120 restaurants and 3,000 dishes. Each dish refers to one restaurant. Menus are filtered for the current profile. The supplied is_open flag governs the simulation. Delivery minutes equal preparation plus great-circle distance at 25 km/h rounded up. A multi-item order uses the slowest dish. The profile accepts coordinates as lat and lng. Without them the city centre is used. Typed address text is stored for delivery and is not geocoded.

PostgreSQL and SQLite use the same accounts table. The unique email, scrypt password verifier, hashed session token, expiry and revision are separate columns. An account's JSON document contains profile, conversation constraints, one single-restaurant cart, pending confirmation and order snapshots. This makes checkout one conditional write. Concurrent edits that lose a revision race reload and retry, up to five times. This is suitable for the exercise's small account histories. At higher volume, split orders, order lines, sessions and confirmations into indexed tables, enforce a unique confirmation reference and move expiry cleanup into a scheduled job.

A preview binds a random ID to the authenticated account, cart revision, amounts, contents and a five-minute expiry. Profile/cart edits invalidate the preview. A retry of a consumed confirmation returns the existing order. Receipt items keep the name, price and quantity captured at purchase. A preview ID alone cannot prove human intent on another host. External clients must surface approval to their users. A production payment system should independently verify an authenticated human approval for each final amount.

## Simulation

At 0, 12, 30, 78 and 120 seconds the status becomes PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY and DELIVERED respectively. Cancellation is allowed only before preparation. The browser's event stream reconnects after platform timeouts. Timers deliver notifications. The schedule in storage determines the state even if the process sleeps.

## Failure observed during development

A client that called tools/list before checkout rejected our successful order response. Its schema validator found undeclared fields including the item snapshot and high-value approval message. We expanded the output contracts and kept an SDK integration test that discovers the tools before placing an order. The mobile cancellation test also caught the cart covering the cancellation result. The UI now stays on the order details.

## Trust and limitations

The test-token endpoint creates a fresh isolated evaluation account, with no access to existing users. Login rotates the active token. The prototype uses process-local request limits, one active login per account and no real payments. Use provider spending caps before exposing a paid key. The public eval endpoint and temporary guest accounts would need stronger abuse controls and cleanup for a commercial launch. The catalogue only covers listed allergens and cannot establish kitchen cross-contact safety. The model sees the current message, the last three exchanges, dish names in the cart and a small eligible shortlist, never passwords or payment credentials.

## AI assistance

AI coding tools helped design and implement the project, produce sample food photography and draft tests and documentation. Checks include TypeScript compilation, SDK calls over HTTP, MCP Inspector, Chromium UI exercises, deterministic clock checks, account isolation, replay and concurrent checkout tests. Claude is limited to interpretation and ranking. It does not calculate payable totals or decide whether to bypass checkout.
