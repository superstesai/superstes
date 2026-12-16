# AUDIT 1 (build run, 2026-12-16 UTC)

Two reviewer agents read the repository on their own, read-only, with no network beyond the local demo. The brief
names `ecc:code-reviewer` and `ecc:security-reviewer`; those agents are not installed on this machine, so two
general-purpose agents were briefed as a code reviewer and a security reviewer. After that I clicked through every page
as an outsider in headless Chrome (`scripts/e2e-ui.mjs`, 1440 and 390 px). Every CRITICAL and HIGH finding is fixed.
Each fix has a test or a live check as evidence.

## Summary

The two reviews overlapped (the same leaf-reuse bug and the same pricing bug were found by both), so 35 findings
describe 31 distinct problems.

| Severity | Found | Fixed | Open |
| --- | --- | --- | --- |
| CRITICAL | 2 (S-C1, C-C1) | 2 | 0 |
| HIGH | 8 (S-H1, S-H2, C-H1 to C-H6) | 8 | 0 |
| MEDIUM | 13 | 10 | 3 (S-M2 partly, S-M4 partly, C-M3) |
| LOW | 12 | 6 | 6 (noted; harmless on a local fork demo) |

After the fixes: forge 35/35 unit + 6/6 fork, `npm test` 22/22 + CLI 6/6, `scripts/e2e-api.mjs` 17/17,
`scripts/e2e-ui.mjs` 86/86 (0 console errors, no horizontal scroll), CLI `run --fork` and `killtest --fork` live
(kill test 25/25 reverted).

## CRITICAL

| ID | Finding | Fix | Evidence |
| --- | --- | --- | --- |
| S-C1 / C-H2 | **A compromised agent could sell everything past the caps.** `Action.fee` was free, and a sell's notional and the slippage floor came from the `slot0` of whatever pool the agent named. A thin pool at an unused fee tier with an absurd price (or a flash-skewed real pool) valued the whole balance at about 0, so no cap fired. | The policy now pins **one fee tier (pool) per token** (`fees[]` next to `tokens[]`, covered by the owner's signature via `policyHash`). `execute` reverts `FeeNotAllowed` for any other pool. The slippage floor and a sell's notional use **`referenceOut` = max(spot, 10-minute TWAP)** from the pool's `observe()`. Pushing the price down in the same block lowers neither. Tick-to-price math was written fresh, and each of its 20 constants was checked to the integer against 120-digit decimal arithmetic. All 42 Robinhood Chain pools have 1,000+ observation slots. | Unit: `test_unpinnedFeeTier_reverts`, `test_spotPushedDown_sellStillValuedAtTwap` (spot / 100 → still `ActionCapExceeded` at the TWAP value), `test_setPolicy_feesMustMatchTokens`, `test_tickMath_knownValues`, `test_policyHashVector` (same hash in JS). Fork: `test_fork_tickMathAndTwap_realPools` (slot0 price lies inside its tick on real NVDA/TSLA pools; spot vs TWAP within 0.3 %), `test_fork_unpinnedFeeTier_refused`. |
| C-C1 / S-H1 | **The agent could sign the same one-time key twice.** The leaf advanced only after a successful submit. A refused or failed submit, plus the next tick, put two WOTS+ signatures on one leaf. Two signatures on one leaf let an attacker forge related messages, so a relayer that kept making `execute` revert could grind a forgery. The journal held a real case (leaf 0 signed for two deadlines). | The runtime now **burns the leaf (saved to disk) before the signature exists**. A failed submit logs "leaf N is burned and will not sign again". The balance is checked before signing, so an unfunded account spends no key. The server-held demo owner key does the same (`ownerBurned`). In the browser, owner leaves are burned in `localStorage` before signing. | e2e-api: "unfunded account: skipped before signing, no one-time key spent" (1,024/1,024 keys left). Code: `server/agent/runtime.mjs` `runItem`, `_ownerSubmit`; `web/js/app.js` `owner()`. |

## HIGH

| ID | Finding | Fix | Evidence |
| --- | --- | --- | --- |
| C-H1 / S-M1 | **Anyone could run owner actions on the kill-test demo account.** `{serverSign:true}` made the server sign a withdraw to any address. That emptied the "undrainable" account without touching ECDSA, while the kill test still showed 0 succeeded. | Server-held owner keys are no longer reachable from the API. `serve.mjs` passes only `{op, params, leaf, sig, path}`, and the runtime answers 403 for server-custody accounts. | e2e-api: "demo account owner actions refused over the API (C-H1)": HTTP 403. |
| S-H2 | **The browser signed whatever the server's intent said.** Its payload check hashed the server's own args, and the tag, chain id and free leaves came from the server. | `checkIntent` compares the intent with what the user typed: token address, recipient, raw amount, caps, quote, router, token list and pinned pools. The tag and chain id now come from the browser's own code. Leaves are burned locally before signing. The CLI does the same for its pause. | e2e-ui: pause, caps and withdraw signed in the browser after the check ("/app caps changed…", "/app withdraw 1 USDG…"). |
| C-H3 | `$1,000` was read as $1 and `$1,500 a week` as $1.50. | Thousands groups are parsed as groups; `2,5` is still a decimal comma. | `test/rules.test.mjs` "thousands separators are grouping, not decimals". |
| C-H4 | A cap or stop joined with "and" after a buy was dropped silently, giving a looser cap than the user wrote. A second trade in the same clause was lost. | Clauses also split on "and"/"but" before a rule keyword. A second trade in one clause is reported in the notes. | "a cap or stop joined with 'and' after a buy is not dropped", "a second trade in the same clause is flagged". |
| C-H5 | The default 1 % slippage could never fill on 1 % fee pools (MSTR, DELL, TSM, …). | The slippage minimum is fee-aware: it must be at least the fee plus 20 bps (validated at compile, create and setPolicy), and the default rises to cover the worst fee in the schedule. | "default slippage covers the pool fee; a slippage below the fee is an error". |
| C-H6 | One broken account stopped the tick loop for every account after it. | Each account ticks in its own try/catch. An account with no code is marked lost. | `server/agent/runtime.mjs` `_tickAll`. |

## MEDIUM

Fixed:
- **C-M1 / C-M6:** a warp racing a tick turned trades into `Expired`, and a rotation during a tick wasted leaves. Fix: one server lock (`withLock`) now covers ticks, warps (`warpAndTick`) and owner actions.
- **C-M2:** errors no longer consume the period; the item retries on the next tick.
- **C-M4:** fork price samples are tagged with their fork, so a restarted fork never reuses another fork's history; the in-memory list is trimmed.
- **C-M5 / S-M3:** `owner-intent` (30/min), `/api/verify/trace` (20/min) and `/rpc` (60/min) are rate-limited. Owner trees are capped at height 8, and the leaf bitmap is read in parallel.
- **C-M7:** a torn journal line no longer breaks `/api/status`: `verifyJournal` reports it, and the next append starts on a fresh line.
- **C-M8:** the browser saves the new owner seed before the create request, so a lost response cannot lose the key.
- **C-M9:** a stop naming two tokens protects both. Stop-only tokens are no longer added to the on-chain allow-list. English words ("be", "nu") are no longer read as tickers.
- **S-L4 (raised here):** the mainnet proxy now parses the JSON and refuses write and sign methods by name; JSON escapes no longer get through.

Open:
- **S-M2 (partly fixed):** with the TWAP floor, a same-block sandwich can no longer push the floor down. A trader can still take up to the user's slippage limit on each trade, because `minOut` is set at the floor and there is no QuoterV2 quote. Stated in /docs limits.
- **S-M4 (partly fixed):** `--allow-origin` was removed from anvil. anvil still runs with `--auto-impersonate` on 127.0.0.1, because the server uses it for fork-only actors. A local process (or DNS rebinding) that reaches port 5521 can impersonate anything on the fork. This is a property of the local fork, not of the contracts, and is stated in REPORT.md.
- **C-M3:** an anvil restart while the server runs is not detected; restart `npm start`. The status page shows the fork as down.

## LOW

Fixed:
- **C-L1:** malformed `amountRaw` and `params: null` now return 400, not 500.
- **C-L2:** "1.2.3" is refused as a withdraw amount.
- **C-L3:** `docs/API.md` now matches the code: prices shape, journal fields, `fees` in intents, the 403 for demo owners, rate limits.
- **C-L4:** a corrupt exposure cache no longer crashes the boot.
- **C-L6 (part):** CLI keygen heights are 2..16, and the CLI reports a failed fork.
- **S-L6 (part):** 500 answers no longer echo internal error text.

Open (noted, harmless on a local fork demo):
- **S-L1:** the fork keeps chain id 4663, so fork digests and the public kill-test key's legacy transactions are valid for 4663. Never fund the kill-test address anywhere.
- **S-L2:** passphrase handling. A short value in `.env` gets a second line appended, the passphrase sits next to the ciphertext on one machine, and the AAD does not bind account or kind.
- **S-L3:** the admin limiter trusts `X-Forwarded-For` when no proxy is configured.
- **S-L5:** the site rate limiter is keyed on the socket address (one bucket behind a reverse proxy).
- **C-L5:** the price shock returns all borrowed stock to the main pool only.
- **C-L6 (rest):** the account view refreshes the cap inputs while the user is editing them. ("twice a day" is now flagged instead of compiled as daily, and a manual tick now waits for the loop instead of reporting "nothing due": both fixed.)

## Outsider click-through

The headless Chrome script (`scripts/e2e-ui.mjs`) loads all 9 pages plus a 404 at 1440 and 390 px and checks every
internal link. It then runs the `/app` flow:
- compile
- create, with the owner key made in the browser
- fund, tick and skip a day
- pause, change caps and withdraw, all signed in the browser after the intent check

It also presses every kill-test button and opens `/exposure`. First run: 3 CSP violations (inline `style=`
attributes), fixed with classes. After the fixes: **86/86**. Screenshots are in `shots/`.
