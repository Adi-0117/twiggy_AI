# Twiggy · Genie

A six-city food ordering simulator with a browser agent and a remote MCP server. Try “order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I am vegetarian” in Bengaluru. Review the cart, change the quantity, then confirm. No money changes hands.

[Live Genie](https://twiggy-ai-lime.vercel.app) · [Health and configured services](https://twiggy-ai-lime.vercel.app/health) · MCP endpoint `https://twiggy-ai-lime.vercel.app/mcp` (POST with bearer token)

## Quick start on Windows

Use Node.js 24.x and npm. In a VS Code PowerShell terminal run

```powershell
git clone https://github.com/Adi-0117/twiggy_AI.git
cd twiggy_AI
npm ci
Copy-Item .env.example .env
npm run dev
```

Open http://localhost:3000. The dev command builds the UI and starts Express. Run it again after frontend edits. The first search creates a temporary vegetarian guest in Bengaluru. Use the city button to change preferences, or sign up before ordering. Saving preferences clears the cart. Orders are simulated on an accelerated two-minute clock.

To enable Claude tool use, put ANTHROPIC_API_KEY in the local .env file and restart. ANTHROPIC_MODEL overrides the default model. Without a key, common English and Hinglish requests use a local parser and rating-based ranking. The browser restores the last 12 exchanges with their ordered dish cards and the active preview. Expand the tool trace to see arguments, timings and result summaries. The interface identifies local mode and reports provider failures. The voice controls depend on browser speech recognition and synthesis support. Try “Bhai kuch teekha 300 ke andar, peanuts nahi”. Speech input requires microphone permission and a secure browser context or localhost.

## Vercel

Import the existing Adi-0117/twiggy_AI repository from [Vercel New Project](https://vercel.com/new). Keep the repository root, use the Other preset and keep the checked-in vercel.json settings. Connect a PostgreSQL database such as Neon via DATABASE_URL, set ANTHROPIC_API_KEY in server-side environment settings, then deploy or redeploy. Keep secrets out of commits. The app creates its tables and index automatically. It moves older embedded receipts into twiggy_orders on the next account write. Back up existing data and avoid mixing old and new writers during an upgrade. Local development uses SQLite by default. Without DATABASE_URL on Vercel, temporary storage can disappear or vary between invocations. Do not submit in that mode.

Check /health for storage=postgres and claude=true. The latter indicates key presence only. Verify an actual chat request, confirm there is no fallback notice, and fetch a menu in Inspector. The deployment must allow anonymous access to the app and token route, and bearer access to /mcp. Keep it available through 31 January.

## Evaluation credentials and Inspector

Replace the local URL with the actual origin for remote testing. Every POST creates a fresh isolated user. Evaluation tokens expire after 24 hours.

```powershell
$base = "http://localhost:3000"
$profile = @{diet="veg"; allergens=@("peanut"); city="Bengaluru"; budget=500}
$token = (Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType "application/json" -Body ($profile | ConvertTo-Json)).token
npx -y @modelcontextprotocol/inspector@2.21.0 --cli "$base/mcp" --transport http --header "Authorization: Bearer $token" --method tools/list
npx -y @modelcontextprotocol/inspector@2.21.0 --cli "$base/mcp" --transport http --header "Authorization: Bearer $token" --method tools/call --tool-name get_menu --tool-arg restaurant_id=R001
```

Use Streamable HTTP with the Authorization header on every request. Supported diets are veg, jain, eggetarian and nonveg. Restaurant IDs and dish IDs are unchanged. The malicious description text is omitted at ingestion. The SDK returns both JSON text and structuredContent. The following names are also available to authenticated REST callers via POST /api/tools/{name} with a JSON argument object.

| Tool | Example arguments |
|---|---|
| search_restaurants | `{"cuisine":"South Indian","veg":true,"max_price":400,"min_rating":4,"max_eta":50}` |
| search_restaurants | `{"together":["masala dosa","idli"]}` finds both at one restaurant |
| get_menu | `{"restaurant_id":"R001"}` |
| add_to_cart | `{"dish_id":"D0001","quantity":1}` |
| edit_cart | `{"dish_id":"D0001","quantity":0}` removes, replacement_id swaps |
| update_cart | `{"revision":0,"items":[{"dish_id":"D0001","quantity":2}],"check_only":true}` uses the revision from view_cart. Omit check_only to apply final quantities atomically. |
| view_cart | `{}` |
| preview_order | `{}` returns confirmation_id |
| place_order | `{"confirmation_id":"<from preview>"}` |
| track_order | `{"order_id":"<from placement>"}` |
| cancel_order | `{"order_id":"<from placement>"}` |

Only call place_order after a user has approved the displayed preview. Above ₹2,000, wait for a second affirmative response after requires_extra_approval and include extra_confirmed=true when retrying. Change the profile first to explicitly increase a default budget. Carts use one restaurant. Preview IDs expire in five minutes. Cancellation stops at PREPARING.

Other routes include POST /api/auth/signup with profile fields plus email and password (10+ characters), POST /api/auth/login, POST /api/logout, GET /api/me, PUT /api/profile, GET /api/restaurants, GET /api/restaurants/:id/menu, POST /api/chat with a text property, and GET /api/orders/:id/events for SSE. See [design and failure notes](ARCHITECTURE.md).

## Validation

```powershell
npm run check
npm test
npm run eval
```

Tests spawn local servers with isolated accounts and make no model calls. `npm run eval -- --set scenarios` replays the project's own reworded and multi-turn conversations. Add `--only <pattern>` to run some cases, `--concurrency 6` for speed or `--out file.json` to save results. Set TEST_URL to a deployed origin to target its HTTP endpoints instead. The eval command reads .env. With a paid provider, set INPUT_USD_M and OUTPUT_USD_M to your input and output prices per million tokens. The script uses returned token counts and illustrative defaults of 1 and 5 USD per million respectively. Review the model call and fallback counts alongside cost.

### Measured results

With Claude Haiku 4.5 enabled locally, 35/40 supplied prompts and 92/93 project scenarios passed across completed batches. One supplied prompt and five scenarios reported fallback. The grader detected no constraint violations in those runs. Interrupted batches were repeated after connection resets. The missed scenario expected Fruit Custard for the cheapest dessert. Genie now resolves that selection directly against displayed prices. Three targeted live rechecks passed without fallback after this change. The full live suite was not repeated after the final change.

The following local runs used Node 24.15.0, in-memory SQLite, HTTP chat and the official MCP client on 27 December 2026. They used the deterministic fallback without a provider key. The reports contain the outcome, timing, cost and reason for each case.

| Metric | [Supplied intents](reports/intents.json) | [Project scenarios](reports/scenarios.json) |
|---|---:|---:|
| Passed | 35/40 (87.5%) | 93/93 (100%) |
| Detected constraint violations | 0 | 0 |
| Average MCP calls | 2.48 | 4.27 |
| Mean / p95 latency | 141 / 570 ms | 151 / 252 ms |
| Model calls / cost | 0 / $0 | 0 / $0 |

Grader v2 recorded 17 exact matches, 7 safe refusals, 6 clarifications and 5 permitted alternatives. The remaining five requests missed their expected outcome.

- Case 5 requests ten paneer biryanis in Pune on a ₹400 profile. No eligible high-value preview exists. Separate scenarios test both approvals using a ₹5,000 budget.
- Cases 15 and 29 requested chicken biryani for two in Delhi and Pune. A different dish requires consent and earns no credit for exact fulfilment.
- Cases 20 and 34 had no eligible dessert within ₹150 in Mumbai and Hyderabad respectively. An unrelated snack earns no credit.

The earlier 38/40 score counted substitutions in 15, 20 and 29. The new grader checks requested dishes and categories, quantities, cart totals, preview contents, approval and saved restrictions. Scenario checks include intermediate offers, carts, approval turns and final receipts. The project scenarios guided development and the supplied set repeats 13 distinct prompts. These runs do not measure generalisation to hidden tests, the deployed service or current Claude behaviour. Earlier model measurements used a different grader. See [the decision log](DECISIONS.md).

To reproduce the no-model runs from a clean shell without loading .env, run the following commands with ANTHROPIC_API_KEY and TEST_URL unset.

```powershell
node tests/eval.ts --out intents.json
node tests/eval.ts --set scenarios --out scenarios.json
node tests/compare.ts
```

[CI](.github/workflows/ci.yml) runs the strict type check, tests, build, both database integration checks and both evaluation suites. The comparison fails on detected violations or a previously passing case that regresses. The storage test creates synthetic accounts and receipts, so use a disposable database via TEST_DATABASE_URL or a fresh SQLite file via DB_FILE.

## Three-line submission summary

Twiggy exposes six cities, 120 restaurants and 3,000 dishes through a commerce API and authenticated MCP tools.  
Genie uses the same tools for conversational search, live cart edits, explicit approvals and tracking, with voice and Hinglish support.  
Server-side diet, allergen and budget checks protect checkout, with reproducible evaluations covering 40 supplied requests.
