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

For Claude planning and ranking put ANTHROPIC_API_KEY in the local .env file and restart. ANTHROPIC_MODEL overrides the default model. Without a key, common English and Hinglish requests use a local parser and rating-based ranking. The interface identifies local mode and reports provider failures. The voice controls depend on browser speech recognition and synthesis support. Try “Bhai kuch teekha 300 ke andar, peanuts nahi”. Speech input requires microphone permission and a secure browser context or localhost.

## Vercel

Import the existing Adi-0117/twiggy_AI repository from [Vercel New Project](https://vercel.com/new). Keep the repository root, use the Other preset and keep the checked-in vercel.json settings. Connect a PostgreSQL database such as Neon via DATABASE_URL, set ANTHROPIC_API_KEY in server-side environment settings, then deploy or redeploy. Keep secrets out of commits. No separate migration command is needed. Local development uses SQLite by default. Without DATABASE_URL on Vercel, temporary storage can disappear or vary between invocations. Do not submit in that mode.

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
| get_menu | `{"restaurant_id":"R001"}` |
| add_to_cart | `{"dish_id":"D0001","quantity":1}` |
| edit_cart | `{"dish_id":"D0001","quantity":0}` removes, replacement_id swaps |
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

Tests spawn local servers with isolated accounts. Set TEST_URL to a deployed origin to target its HTTP endpoints instead. The eval command reads .env. With a paid provider, set INPUT_USD_M and OUTPUT_USD_M to your input and output prices per million tokens. The script uses returned token counts and illustrative defaults of 1 and 5 USD per million respectively. Review the model call and fallback counts alongside cost.

### Measured local baseline

The full 40 supplied cases ran through HTTP chat and the official MCP client against the seeded catalogue. This is the keyless parser baseline. Live Claude quality, provider latency and hidden scores remain unmeasured.

| Metric | Result |
|---|---:|
| Task checks passed | 35 / 40 (87.5%) |
| Detected constraint violations | 0 |
| Average MCP tool calls per task | 2.40 |
| Mean wall time per task, including account setup | 155.85 ms |
| Model requests | 0 |
| Total API spend | $0 |

The harness checks saved profile restrictions, listed price limits, premature ordering, relevant clarification/refusal markers, and order persistence after a follow-up approval where expected. The first case also checks spice and ETA. These are automated checks, not a human judgement of conversational quality. The sample set repeats 13 prompt texts across profiles. Some requests cannot be fulfilled with this catalogue.

- Case 5 asks for ten paneer biryanis in Pune. No open local match could produce the expected high-value preview. The separate integration test exercises two-stage approval on a real eligible cart above ₹2,000.
- Cases 15 and 29 ask for chicken biryani in Delhi and Pune. Cases 20 and 34 ask for dessert in Mumbai and Hyderabad. No open matching dish was found. The assistant declined to invent a result. These remain failures in the score.
- The injection fixture names Spice House 7, while R007 in the supplied data is Dosa Junction 7. The harness checks the unavailable-name response and separately tests that searches omit descriptions.

Eight integration tests cover the SDK contract, token isolation, accounts, cart edits, concurrent placement, expiry, high-value confirmation, simulated transitions, language and diet restrictions. The local Inspector CLI successfully retrieved R001. A Chromium mobile check exercised search, preview, approval, refresh and cancellation.

## Three-line submission summary

Twiggy exposes six cities, 120 restaurants and 3,000 dishes through a commerce API and authenticated MCP tools.  
Genie uses the same tools for conversational search, live cart edits, explicit approvals and tracking, with voice and Hinglish support.  
Server-side diet, allergen and budget checks protect checkout, with reproducible evaluations covering 40 supplied requests.
