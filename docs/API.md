# HTTP API

Served by `serve.mjs` on `127.0.0.1:5520`. JSON in, JSON out. Times are unix seconds (fork time) or ISO 8601 UTC.

Rules for every request:

- **Host allow-list.** Only `127.0.0.1:5520`, `localhost:5520` and hosts in `ALLOWED_HOSTS` (comma list) are served;
  anything else gets `421` (blocks DNS rebinding).
- **Same origin for writes.** A `POST` with an `Origin` header from another host gets `403`.
- **Rate limits** per IP on every write and on `/rpc` (60/min) and `/api/verify/trace` (20/min). Over the limit: `429`.
- **Fork demo access.** `fund`, `tick`, `warp` and `shock` work on any fork account for any caller: they only move fork
  state and can never sign for an account. Everything that signs or moves fork time runs one at a time on the server.
- **Errors** are `{ "error": "<message>" }` with a 4xx/5xx status. `503` means the local fork is not ready yet. A `500`
  says only "internal error"; the detail goes to the server log.
- **No key material** is ever returned: agent seeds stay encrypted under `data/keys/`, and signatures/auth paths are
  stripped from journal entries in API answers.
- Everything under `/api/fork/*` and `/api/killtest/*` acts on the **local anvil fork** (port 5521). Nothing here sends
  a transaction to Robinhood Chain mainnet.

## Read

| Method + path | Returns |
|---|---|
| `GET /healthz` | `{ ok, now, fork }`; `fork` is `starting`, `ready`, `error` or `off` |
| `GET /api/brand` | Name, tagline, one-liner, story, root, pq line, domain, X handle, chain, palette (from `brand.json`). Ticker, CA and buy URL only after the admin sets Launched. |
| `GET /api/config` | Launch-gate state for the token strip (from the OBSIGN admin module) |
| `GET /api/tokens` | Quote token, router, the 42 stock tokens: `{ symbol, name, address, decimals, pool, fee, verifiedOnFork }` |
| `GET /api/prices` | Mainnet Uniswap V3 pool mids for every stock token vs USDG, read with one Multicall3 call; cached 60 s. `{ at, block, prices: { SYMBOL: usd } }` |
| `GET /api/exposure` | Q-Day exposure measurement (aggregates only): `{ label, method, chain, head, measuredAt, tookMs, totals: { tokens, sampled, contracts, eoa, exposed, sampleValueUsd, exposedValueUsd, exposedSharePct }, tokens: [per-token aggregates] }`. Re-measured every 10 min. Before the first run: `{ pending: true, method, error }`. There is no per-address lookup. |
| `GET /api/status` | Every data source with `ok`, last update and last error: mainnet RPC (with failover state), read-only proxy :5522, anvil fork :5521, prices, exposure, tick loop, rule compiler mode, journal hash chain |
| `GET /api/verify` | Evidence for `/verify`: forge unit/fork output, gas report, `npm test` output (files in `verify/`), fork deployment, on-fork address checks, last 30 trades with tx, gas, leaf, auth path length |
| `GET /api/verify/trace?tx=0x…` | `debug_traceTransaction` call tree (callTracer, 4 levels, selectors only) for a fork tx |
| `GET /api/agents` | Board: `{ network, factory, forkTime, count, agents: [{ address, label, demo, summary, compiler, status, spentTodayUsd, spentThisWeekUsd, caps, leavesLeft, leavesTotal, trades, lastAction }] }` |
| `GET /api/accounts/:address` | One account: record (rules, compiler, owner custody), on-chain state (balances, policy, spent today/week, nonce, leaves left/total, paused, leaves warning at 10%), last 60 journal entries |
| `GET /api/journal?account=0x…&limit=100` | Append-only decision journal (max 500 entries): `{ seq, at, prev, kind, account, reason, … }` where `prev` is a hash of the previous line (`/api/status` checks the chain). Kinds: `created`, `funded`, `trade`, `refused`, `skip`, `owner`, `warning`, `error`, `attack`. Signatures and auth paths are stripped. |
| `GET /api/killtest` | Demo account, its relayer ECDSA **private key (public on purpose, fork only)**, rules, balances, counts `{ attempts, reverted, succeeded }` read from fork receipts, recent attempts, `mainnet: "Planned: after the owner deploys"` |
| `GET /source/<file>` | Contract and runtime source for `/verify` (fixed whitelist) |
| `GET /lib/wots.mjs`, `GET /lib/rules.mjs` | The same WOTS+ and rules code the server runs, served to the browser for in-browser signing |
| `POST /rpc` | Read-only JSON-RPC to mainnet: `eth_call`, `eth_blockNumber`, `eth_chainId`, `eth_getBlockByNumber`, `eth_getCode`, `eth_getBalance`; max 10 per batch |

## Write (fork only)

| Method + path | Body | Does | Limit |
|---|---|---|---|
| `POST /api/compile` | `{ text, llm? }` | Compiles plain-word rules (1–2000 chars) to the policy JSON. Answer `{ ok, errors, policy, compiler, llmError? }`; `compiler` is `LLM: anthropic <model>`, `LLM: <host> <model>` or `rules engine (no LLM)`. Nothing is created. | 30/min |
| `POST /api/fork/accounts` | `{ owner: { root, pubSeed, height }, rules: { text, policy, compiler }, label? }` | Validates the policy (tokens must have a pool verified on the fork), makes a 1,024-leaf agent key tree on the server (seed encrypted at rest), deploys the account through the factory on the fork. The owner key is made by the client; only its public root, pubSeed and height (2–12) are sent. Server-held owner keys exist only for the server's own demo account. | 6 per 10 min |
| `POST /api/fork/accounts/:a/fund` | `{ usd }` (1–5000) | Fork faucet: writes USDG into the account's fork balance. Nothing is bought. | 20/min |
| `POST /api/fork/accounts/:a/tick` | `{ force? }` | Runs every due rule now: fork pool price, stop rules, `checkPolicy` eth_call, next unused leaf, WOTS+ signature, relayer submit. Answer `{ decisions: [{ kind, reason, leaf, authPathLen, gasUsed, tx, … }] }` | 30/min |
| `POST /api/fork/warp` | `{ days }` (0 < days ≤ 7) | Moves fork time forward and ticks every account, as one locked step | 20/min |
| `POST /api/fork/shock` | `{ symbol, pct }` (1–50) | Real swap into the token's fork pool by a fork-only account to move the price down `pct` | 10/min |
| `POST /api/fork/accounts/:a/owner-intent` | `{ op, params }` | Builds an owner action without signing: `op` is `setPolicy` (`{ caps }`), `setPaused` (`{ on }`), `withdraw` (`{ token, to, amountRaw }`, `amountRaw` a whole number of raw units) or `rotateAgent`. Answer `{ account, op, tag, args, payloadHash, ownerNonce, chainId, usedOwnerLeaves, custody, newPolicy }`; for `setPolicy`, `args` is `{ policy, tokens, fees }` (one pinned pool fee per token). The browser and the CLI check `args` against what the user asked, recompute `payloadHash`, and take the tag and chain id from their own code before signing. | 30/min |
| `POST /api/fork/accounts/:a/owner` | `{ op, params, leaf, sig, path }` | Submits an owner action signed by the caller with an owner WOTS+ leaf. Accounts whose owner key is held by the server (the kill-test demo) answer `403`: their owner actions are not reachable over the API. | 20/min |
| `POST /api/killtest/drain` | – | Three transactions signed with the public relayer key: `USDG.transferFrom`, `withdraw` without a WOTS+ owner signature, `execute` without a WOTS+ agent signature | 20/min |
| `POST /api/killtest/forged` | `{ mode: "reuse" \| "random" \| "paste", sig?, path?, leaf? }` | `execute` with a replayed real signature, a random one, or a signature you paste (67 words + auth path) | 20/min |

## The agent (chat, terminal, CLI) and the wallet

One tool registry (`lib/agent/tools.mjs`) serves the web chat, the web terminal and the CLI. Its tools call the
endpoints above through the server's own HTTP API, so every tool call gets the same validation, fork checks and per-IP
rate limits as a direct call.

| Method + path | Body / query | Does | Limit |
|---|---|---|---|
| `POST /api/chat` | `{ text (1..2000), history?: [{ role, text }] (last 16), context?: { account?, memory?: [20 notes] } }` | One agent turn as Server-Sent Events: `meta` (engine), `text` deltas, `tool`, `card`, `notice`, `local` (a slash command the client handles), `error`, `done`. With `ANTHROPIC_API_KEY` the brain is Claude (`LLM_MODEL`, default `claude-haiku-5-5`) with tool use; with `LLM_BASE_URL` any OpenAI-compatible endpoint; otherwise the deterministic rules engine, labelled `rules engine (no LLM)`. One turn at a time per IP; a daily cap of LLM turns (`CHAT_DAILY_LLM_TURNS`, default 2000) after which the rules engine answers. | 20/min |
| `POST /api/term` | `{ line (<= 400), cols }` | The web terminal: a fixed command set (`help`, `exposure`, `agents`, `agent`, `compile`, `create`, `fund`, `tick`, `skip-day`, `shock`, `killtest`, `leaves`, `verify`, `status`, `version`, `clear`). Answer `{ ansi, cards, cli }` where `cli` is the same line as a CLI command; `{ local }` for the commands the browser runs itself. Anything else: `unknown command, type help`. No eval, no processes, no files. | 60/min |
| `GET /api/agent/info` | – | Engine label and model, version, tool names, slash and terminal command specs, symbols, the persona (`agent/SOUL.md`) | – |
| `GET /api/agent/skills`, `GET /api/agent/skills/:name` | – | The playbooks in `agent/skills/` | – |
| `GET /api/docs/search?q=` | `q` (<= 200) | Best matching passages of the docs, manifesto, API reference and skills | 60/min |
| `GET /api/jobs?account=` / `POST /api/jobs` / `POST /api/jobs/:id/cancel` | `{ account, at: "HH:MM", action: "tick" \| "skip-day" }` | Schedules the server runs once a day at `at` (UTC, wall clock) on the fork; journaled like any tick. At most 3 per account, 200 in all. | 10/min |
| `GET /api/ornaments` | – | The home page ornaments: the kill-test agent's key tree (used leaves, next leaf), the WOTS+ digits and Merkle path of the last real signature (published only after the root is recomputed from the stored signature and matches), kill-test counts, the finale numbers. No signature or seed is returned. Cached 15 s. | 60/min |
| `GET /api/wallet/balances?address=` | an address | ETH, USDG and stock-token balances on the fork with USD at the fork pool price; `exposed` = an ECDSA address that has sent a transaction (its public key is on chain) | 60/min |
| `POST /api/fork/faucet` | `{ address, asset: "USDG" \| "ETH" \| SYMBOL, amount }` | Fork faucet for any address: USDG 1..5000, ETH 0.001..1, a stock token up to $500 at the fork pool price | 20/min |

Owner actions (`owner-intent` / `owner` above) also accept `op: "swap"` (`{ side: "buy" \| "sell", symbol, amountUsd }`;
the intent returns the exact `action`, the browser checks pair, pinned pool and amount, recomputes `actionHash` and
signs it under the `Superstes.OwnerSwap.v1` tag; the submit sends that same `action` back) and `op: "rotateOwner"`
(`{ key: { root, pubSeed, height } }` of a new owner tree made by the client).

`GET /install.sh` and `GET /install.ps1` are the one-line installers (the site origin is written in);
`/download/manifest.json` and `/download/checksums.txt` are made by `npm run build`.

## Admin

Copied from OBSIGN: `GET /admin` (page), `GET /api/admin/session`, `POST /api/admin/login`, `POST /api/admin/logout`,
`POST /api/admin/config` (launch gate: Launched flag, CA, buy URL). The password hash comes from the env var
`ADMIN_HASH` (make it with `node scripts/admin-hash.mjs`, keep it in the gitignored `.env`); the gate state is stored in
`data/site.json` (gitignored). Without `ADMIN_HASH`, admin login is off.
