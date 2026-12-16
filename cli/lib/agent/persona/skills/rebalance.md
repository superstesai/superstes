---
name: rebalance
summary: Move a position back toward a target by pairing a sell rule with a buy rule.
---
# Rebalance

The agent has no "target weight" order. A rebalance is two plain rules:

1. Read the account (`account_status`): balances and the current policy.
2. Write the pair, for example "sell $30 of TSLA every week, buy $30 of NVDA every week, never more than $60 a week".
3. `compile_rules`, show the POLICY card, let the owner confirm a new account, or change caps on the current one (owner-signed `setPolicy` in Manual mode).
4. Never promise a final weight: prices move, and the caps bound every trade.
