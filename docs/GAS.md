# Gas

All numbers are measured, not estimated, after the AUDIT-1 fixes (pinned pool per token + 10-minute TWAP check).
Sources: `verify/forge-fork.txt` and `verify/gas.txt` (regenerate with `node scripts/verify-artifacts.mjs`), and the
decision journal of the local fork (`data/journal.jsonl`, shown on `/verify`). Robinhood Chain is an Arbitrum Orbit
chain: L2 execution gas below, plus the chain's own L1 data fee, which depends on calldata size (a WOTS+ signature is
67 × 32 = 2,144 bytes, the auth path 32 bytes per level).

## `execute` (one agent trade: WOTS+ verify + policy check + spot and TWAP read + Uniswap swap)

| Where | Tree height (auth path) | Gas | Note |
|---|---|---|---|
| Fork test, buy $20 NVDA through the real SwapRouter02 (fee 500 pool) | 3 | 617,326 | `test_fork_buyNvda_thenSell_throughRealRouter`, first trade: cold storage for leaf bitmap, day and week spend |
| Fork test, sell the NVDA back | 3 | 531,409 | same test, warm slots |
| Runtime on the fork (the server's tick loop, real pools) | 10 | 424,732 – 590,867, median 491,553 | 25 trades after the fix |
| Unit tests, mock router and mock pool | 3 | 73,076 min / 187,685 median / 626,501 max | `verify/gas.txt`; the min is a revert path |

Where it goes, roughly: the WOTS+ check is 67 hash chains of up to 15 keccak steps each with bitmask XOR (about 1,000
keccak calls in the worst case), then one keccak per auth-path level to reach the root. The policy check reads the
pool's `slot0` and `observe` (10-minute TWAP); the TWAP read added about 70,000–80,000 gas per trade. The swap itself
(router + pool + two token transfers) is the other large part.

## Owner actions (owner tree height 6)

| Action | Gas |
|---|---|
| `setPaused` | 206,084 – 291,189 |
| `setPolicy` (caps) | 246,257 – 267,498 |
| `withdraw` (USDG) | 226,811 – 231,516 |
| `rotateAgent` | 296,725 (unit test) |

## Deploy

| What | Gas |
|---|---|
| `SuperstesFactory` deployment | 4,589,872 gas; runtime 21,066 bytes (it carries the account's creation code) |
| New account via `factory.create` (CREATE2, includes the account's bytecode) | 3,828,732 – 3,845,868 |
| `SuperstesAccount` runtime size | 16,611 bytes (limit 24,576) |
