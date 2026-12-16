# Superstes

![Superstes: the agent that survives Q-Day](brand/logos/superstes/final/lockup-dark.png)

An AI agent account for Robinhood Chain stock tokens whose own key is post-quantum. You write rules in plain words;
the agent runs them; every action it takes must carry a one-time WOTS+ hash signature from a Merkle key tree, and the
account contract checks that signature and your on-chain caps before anything moves. The agent's ECDSA wallet only pays
gas: its key is printed on the kill-test page, and you can try to drain the account with it.

Everything in this repository runs against a **local anvil fork of Robinhood Chain**. Nothing is deployed on mainnet.

## Run it

Needs Node 20+ and [Foundry](https://getfoundry.sh) (for `anvil`; `forge` only for the contract tests).

```sh
npm install
npm start
```

`npm start` brings up three local services:

| Port | What |
|---|---|
| `127.0.0.1:5520` | the site and `/api/*` |
| `127.0.0.1:5521` | anvil, forking Robinhood Chain mainnet through the proxy (chain id 4663, auto-impersonate, fork only) |
| `127.0.0.1:5522` | read-only mainnet RPC proxy (refuses every write method and every browser request) |

On boot the server checks the router, USDG and all 42 stock-token pools on the fork, deploys the factory, creates the
kill-test demo account (funded from the fork faucet, one real WOTS+ trade) and starts the agent tick loop (every 60 s).
The fork's state lives in memory: restart and it starts from a fresh mainnet block (old accounts show as "lost").

Pages: `/` home with the live exposure number, `/app` build an agent, `/killtest`, `/agents`, `/exposure`, `/verify`,
`/status`, `/docs`, `/manifesto`, `/admin` (launch gate).

## Tests

```sh
npm test                                   # node --test: WOTS+ vectors, rules, keystore, LLM fallback, artifacts, CLI sync + CLI smoke
cd contracts && forge test -vv             # 30 unit tests (fork tests skip without FORK_RPC)
FORK_RPC=http://127.0.0.1:5522 forge test --match-contract Fork -vv   # 4 fork tests: real NVDA/TSLA swaps through SwapRouter02
npm run e2e                                # the /app flow over HTTP against a running npm start (14 checks)
npm run e2e:ui                             # headless Chrome click-through at 1440 and 390 px, screenshots to shots/
npm run verify                             # re-runs forge + npm test and writes the output shown on /verify (verify/)
```

The fork tests read mainnet state through a fork; they never send a mainnet transaction.

## CLI

`cli/` is the npm package `superstes` (not published yet). From the repo:

```sh
node cli/bin/superstes.mjs --help
node cli/bin/superstes.mjs compile "buy \$20 of NVDA every day, never more than \$100 a week"
SUPERSTES_KEY_PASSPHRASE='twelve+ chars' node cli/bin/superstes.mjs keygen
node cli/bin/superstes.mjs killtest --fork      # needs npm start
node cli/bin/superstes.mjs run --fork
node cli/bin/superstes.mjs exposure
node cli/bin/superstes.mjs agents --api http://127.0.0.1:5520
```

Once published: `npx superstes <command>`. See [cli/README.md](cli/README.md).

## API

Every endpoint is in [docs/API.md](docs/API.md). The UI is static HTML/CSS/JS that calls `/api/*` only.

## Architecture

```
contracts/src/SuperstesAccount.sol   account: agent key tree + owner key tree (separate), leaf bitmaps, policy, execute,
                                     owner ops (setPolicy, setPaused, rotateAgent, rotateOwner, withdraw), reentrancy guard
contracts/src/WotsVerifier.sol       WOTS+ (keccak, w = 16, 67 chains) verify + Merkle root from auth path
contracts/src/SuperstesFactory.sol   CREATE2 factory + registry
lib/wots.mjs                         the same WOTS+ / Merkle / digests in JS (Node and browser; test vectors shared with forge)
lib/rules.mjs, lib/llm.mjs           rule compiler: optional LLM (Anthropic or OpenAI-compatible), schema-validated,
                                     deterministic "rules engine (no LLM)" fallback
lib/keystore.mjs                     scrypt + AES-256-GCM seed encryption
server/agent/                        keys (encrypted at rest, tree built in a worker), runtime (tick loop), journal (append-only, hash-chained)
server/fork.mjs                      anvil boot, address checks, deploy, relayer, faucet, time warp, price shock
server/killtest.mjs                  public-key drain attempts, replayed and forged signatures
server/exposure.mjs, prices.mjs      mainnet reads: Q-Day exposure sample (aggregates only), pool mid prices
server/proxy.mjs                     read-only mainnet proxy for anvil
serve.mjs                            site, /api/*, host allow-list, same-origin writes, rate limits, CSP
web/                                 plain UI; web-launched/ is built from it by `npm run build` (token strip after Launched)
cli/                                 npm CLI
```

One tick of an agent: read the fork pool price → check stop rules → build the swap → `checkPolicy` via `eth_call`
(caps, tokens, slippage, pause) → take the next unused leaf → sign the digest
`keccak256(abi.encode(tag, chainId, account, nonce, leaf, actionHash))` → simulate → submit through the relayer → write
the decision and its reason to the journal. Gas per trade is in [docs/GAS.md](docs/GAS.md) (about 425k–620k on the fork
with a 1,024-key tree).

## Configuration

Copy `.env.example` to `.env`. Nothing is required. Without an LLM key the compiler is the deterministic rules engine
and the UI says so. The key-file passphrase is generated into `.env` on first start if you do not set one. Keys are
never logged and never returned by any API.

## Honest limits

- **One-time keys run out.** Each WOTS+ leaf signs once. The agent tree has 1,024 leaves; the UI warns at 10% left and
  the owner rotates the agent key with one owner signature. The owner tree has 64.
- **An LLM can misread your rules.** That is why the caps (per trade, per UTC day, per week, max slippage, allowed
  tokens, pause) live in the contract, and you confirm the compiled JSON before the account exists.
- **The chain is still ECDSA.** Robinhood Chain and the relayer that pays gas use ECDSA. The hash signatures protect the
  account's authority over its funds; they do not make the chain post-quantum.
- **Prices and liquidity are third-party.** Trades go through public Uniswap pools. Each token is pinned to one pool
  (fee tier) in the policy, and the slippage floor and the value of a sell use the larger of the pool's spot price and
  its 10-minute TWAP, so pushing the price down in the same block does not loosen them. A sustained move over 10
  minutes still moves both.
- **Fork only.** The contracts are tested on a fork and not audited by a third party. Mainnet deployment is planned
  after the owner deploys (`contracts/script/Deploy.s.sol`, not run).

## License

MIT
