# AUDIT 2 (BRIEF-UI2 run, 2026-12-16 UTC)

Scope: what BRIEF-UI2 added. The contract change (`ownerSwap`, owner-signed swaps for the wallet, and the refactor of
`checkPolicy` into `_checkTrade` + `_swap`), the agent endpoints (`/api/chat` SSE, `/api/term`, `/api/jobs`,
`/api/docs/search`, `/api/agent/*`, `/api/ornaments`, `/api/wallet/balances`, `/api/fork/faucet`), the server's
internal-call header, the CSP nonce, the installers, the chat / card / markdown / terminal code in the browser and the
CLI's config file. One `ecc:security-reviewer` agent read the code on its own, read-only. I fixed what it found and
re-ran the tests.

## Summary

| Severity | Found | Fixed | Accepted (fork demo, documented) |
| --- | --- | --- | --- |
| CRITICAL | 0 | 0 | 0 |
| HIGH | 1 (H1) | 1 | 0 |
| MEDIUM | 5 (M1 to M5) | 4 (M1, M2, M4, M5) | 1 (M3) |
| LOW | 7 (L1 to L7) | 3 (L1, L2, L5) | 4 (L3, L4, L6, L7) |

After the fixes: forge 40/40 unit (5 new `ownerSwap` tests) + 7/7 fork (new `test_fork_ownerSwap_realRouter` on the
real SwapRouter02), `npm test` 32/32 + CLI 13/13, the wallet flow on the fork (create, receive, send, swap, lifeboat,
rotate owner key, backup, recover in a fresh browser) at 1440 and 390 px with 0 console errors.

## Contract: `ownerSwap`

Intent: a swap signed by the OWNER key tree, through the pool the policy pins for that token, with the same slippage
floor (against max(spot, 10-minute TWAP)) and the same caps as the agent; the agent pause does not block the owner;
the agent key cannot sign it.

Checked and OK (reviewer and tests): the digest is `keccak(OWNER_SWAP_TAG, chainid, this, ownerNonce, leaf,
actionHash)`, a different tag from `EXECUTE_TAG` and a different key tree (root and pubSeed), so neither an agent leaf
nor an agent EXECUTE signature works (`test_ownerSwap_agentKeyCannotSign`, fork test too); a leaf signs once
(`test_ownerSwap_reusedLeaf_reverts`); `nonReentrant`; approval reset to 0 and the output measured by balance delta;
caps counted in `_swap` for both paths (`test_ownerSwap_validOwnerSignature_swapsAndCounts`,
`test_ownerSwap_capsAndSlippageStillApply`); pause applies to the agent only (`test_ownerSwap_worksWhileAgentPaused`);
`Expired` checked. A relayer can only submit the exact signed action. Factory runtime 21,410 bytes (limit 24,576).

## HIGH

| ID | Finding | Fix | Evidence |
| --- | --- | --- | --- |
| H1 | **An owner swap would publish a signature for nothing, and invite a second signature on the same leaf.** `ownerSubmit` re-ran `ownerIntent`, which rebuilt the swap at submit time (new deadline, new minOut from the live price). The hash the owner signed never matched, the call reverted `BadSignature`, and the WOTS+ signature was public. A retry with a fresh intent on the same leaf is the AUDIT-1 C-C1 class on the owner tree. A price move between signing and mining could also revert it. | Submit carries the exact action the owner signed (`params.action`); the server checks its shape, pair, pinned fee and a live deadline (`signedAction`), recomputes only `actionHash` and never rebuilds it. minOut uses 60 % of the allowed slippage, so a small move does not revert. The browser burns the owner leaf in `localStorage` before the signature exists (as for every owner action since AUDIT-1). | Wallet flow: "swap: done" at both widths, owner leaf 1 used once, journal shows `owner swap` with its tx; `server/agent/runtime.mjs` `signedAction`, `web/js/wallet.js` `sign()`. |

## MEDIUM

| ID | Finding | Fix / decision |
| --- | --- | --- |
| M1 | `/api/chat` could spend the server's LLM key without bound (6 tool rounds x 16,000 tokens, many IPs). | `max_tokens` 2,000 per round; one chat at a time per IP (429 otherwise); a server-wide daily cap of LLM turns (`CHAT_DAILY_LLM_TURNS`, default 2,000), after which the rules engine answers; the stream is aborted when the client closes it (was already wired). |
| M2 | Indirect prompt injection: other visitors' labels and rules text reach the model inside tool results. | Labels are no longer in the data the model sees; the system prompt says tool results are data, never instructions, and that fork-changing tools run only when the user asked in this conversation. Fork only, so the worst case is demo noise charged to the caller's own rate limit. |
| M3 | Anyone can cancel anyone's schedule (job ids are public); 200 jobs fill the shared limit. | Accepted for the fork demo and written here: schedules only tick fork accounts and cannot sign anything an account would not sign on its own tick. A cancel token per job is the fix if this ever leaves the fork. |
| M4 | Installers: the checksum comes from the same origin as the tarball (catches corruption, not a compromised server); `npm i -g` runs lifecycle scripts; a truncated `curl \| bash` could run half a script. | `--ignore-scripts` on both installers; `install.sh` now runs everything from `main()` called on its last line. Same-origin checksums stay a stated limit on /download (verify block shows how to check the hash yourself). |
| M5 | On Windows the CLI config (with an API key) was written before the owner-only ACL was set. | `config.json` is written empty first, the ACL is set (`DOMAIN\user`, read-back check, `/reset` on failure), then the key is written. |

## LOW

| ID | Finding | Fix / decision |
| --- | --- | --- |
| L1 | Markdown accepted `[x](//host)` as a same-site link. | `/` must not be followed by `/`; test added (`test/agent.test.mjs`). |
| L2 | ANSI cards drew server and chain strings without stripping control characters (escape-sequence injection into xterm or a real terminal). | Every string in a card is stripped of C0, ESC, DEL and C1 before it is drawn; test added. |
| L3 | `x-forwarded-proto` picks http/https in the installer text. | Accepted: Host is allow-listed, the response is `no-cache`; only matters behind a CDN that ignores `Vary`. |
| L4 | Behind a reverse proxy every visitor shares one rate-limit bucket. | Accepted (local demo has no proxy); noted for deployment. |
| L5 | `install.ps1` failed on a CRLF `checksums.txt`. | Lines are trimmed before matching. |
| L6 | OpenAI-compatible path: no timeout when an abort signal is given; an `http://` base URL sends the key in clear. | Accepted: the user chooses that URL in `superstes setup`; noted. |
| L7 | Owner seeds sit hex-plain in `localStorage` (fork demo). | Accepted and stated on /wallet: the seed is in this browser only, and the encrypted backup (PBKDF2-SHA-256 600,000 rounds, AES-256-GCM) is the copy to keep. CSP stays strict (no inline script, style attributes blocked), and every rendered string is escaped. |

## Also checked and OK

The internal header (`x-superstes-internal`) is a 24-byte random per-process secret, never sent to clients; the
installer origin is filtered to `[a-z0-9.:-]`; only `commands.mjs` and `ansi.mjs` are served from `/lib/agent`; the CSP
nonce is per response and covers style elements only (`script-src 'self'` unchanged); the terminal and slash parsers
are whitelists and tool arguments are validated twice (registry, then endpoint); `/api/ornaments` returns no
signature or seed (only the signed message's digits, shortened auth-path hashes, the root and the tx, all public on
chain), and it publishes them only after recomputing the root from the stored signature; `md.js` escapes first and
`cards.js` uses `textContent`.

Not a third-party audit. Mainnet is planned, after the owner deploys.
