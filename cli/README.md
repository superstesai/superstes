# superstes

A terminal AI agent for an agent account on Robinhood Chain whose own key is post-quantum. The agent signs every action with a
one-time WOTS+ key from a Merkle key tree; the account contract checks that hash signature and your on-chain caps before
anything moves. Its ECDSA wallet only pays gas.

Node 20 or newer. Two dependencies (`@noble/hashes`, and `@anthropic-ai/sdk` for the optional Anthropic brain).

```sh
superstes            # the interactive agent: chat, /commands with Tab completion, tool cards, Ctrl+C stops a reply
superstes setup      # pick a brain: Anthropic, any OpenAI-compatible URL, or the rules engine (no LLM)
superstes --help
```

## The agent

| Command | What it does |
|---|---|
| `superstes` | Interactive chat in your terminal. Plain words in; the same tools as the web chat on the site (compile rules, run a tick, skip a day, attack the demo account, read accounts, docs). Slash commands: `/help /new /agents /agent /policy /fund /tick /skip-day /killtest /leaves /memory /skills /schedule /jobs /wallet /model /status /clear`. A confirmed policy makes your owner key tree here and saves it encrypted in `~/.superstes/keys/`. History: `~/.superstes/sessions/`. |
| `superstes setup` | Writes `~/.superstes/config.json` (owner-only: chmod 600, or an ACL for your user on Windows). Flags for scripts: `--provider anthropic|openai-compatible|none --key --base-url --model --api`. |
| `superstes chat "<message>"` | One message, the answer, exit. `--json` prints every event. |
| `superstes skills [name]` | The agent's playbooks (dca-setup, rebalance, pause-and-withdraw, rotate-keys, kill-test). |
| `superstes memory [add <note>|forget <n>|clear]` | Standing notes the agent reads with every message (`~/.superstes/memory.json`). |
| `superstes jobs` | Your schedules; the site's server runs them on the fork. |
| `superstes doctor` | Checks Node, the config, the brain, the site, the fork and `~/.superstes`. |
| `superstes agent <addr>`, `fund <addr> <usdg>`, `tick <addr>`, `skip-day [days]`, `shock <TOKEN> <pct>`, `leaves <addr>`, `verify`, `status` | The web terminal's commands, same parser, same output. |

Without a brain configured, the agent runs on the deterministic rules engine and says `rules engine (no LLM)`.
Output is plain text when piped or with `NO_COLOR`.

## Classic commands

| Command | What it does | Needs |
|---|---|---|
| `superstes keygen [--height 10] [--out file]` | Makes a WOTS+ key tree (2^height one-time keys) on your machine and saves the seed encrypted with scrypt + AES-256-GCM. Prints the root and pubSeed, never the seed. Refuses to overwrite a file. | `SUPERSTES_KEY_PASSPHRASE` (12+ characters) |
| `superstes compile "<rules>"` | Compiles plain-word rules into the JSON policy the contract enforces (tokens, caps per trade / UTC day / week, max slippage, schedule, stop rules). | Nothing. With `LLM_BASE_URL` (any OpenAI-compatible endpoint) or `ANTHROPIC_API_KEY` plus `npm i @anthropic-ai/sdk` next to it, it uses an LLM; without one it uses the deterministic rules engine and says `rules engine (no LLM)`. `--no-llm` forces the rules engine. |
| `superstes exposure` | Share of sampled stock-token value held in accounts whose ECDSA public key is already on chain. Aggregates only. | A running site |
| `superstes agents` | Agent accounts on the site's fork: rules, spend against caps, one-time keys left, last action. | A running site |
| `superstes run --fork` | Creates an agent account on the local fork, funds it from the fork faucet, runs a tick, skips days (`--days 2`), then pauses it with an owner signature made in the CLI process. Every trade prints its leaf index, auth path length, gas and tx hash. | A running site with its fork |
| `superstes killtest --fork` | Uses the demo agent's ECDSA key, which is public on purpose, to try to drain the account: three signed transactions, a replayed signature and a forged one. Each is a real transaction on the fork; all revert. | A running site with its fork |

Without `--fork`, `run` and `killtest` print `Planned: after the owner deploys` and exit 2: there is no mainnet
deployment yet.

## Which site

API commands talk to `--api <url>`, else `SUPERSTES_API`, else `http://127.0.0.1:5520`, which is what `npm start`
serves from the repository (site on 5520, local anvil fork of Robinhood Chain on 5521, read-only RPC proxy on 5522).

```sh
git clone <repo> && cd <repo> && npm install && npm start
npx superstes killtest --fork
npx superstes run --fork --rules "buy \$10 of TSLA every day, never more than \$40 a week"
```

`--json` prints the raw API answer for any command.

## Limits

- Each WOTS+ key signs once. A tree of height 10 holds 1,024 signatures; rotate the agent key before it runs out.
- An LLM can misread rules. That is why the caps live in the contract: read the compiled policy before you confirm it.
- Robinhood Chain itself and the relayer that pays gas still use ECDSA. The hash signature protects the account's
  authority, not the chain.
- Prices and liquidity come from third-party Uniswap pools.

MIT licensed.
