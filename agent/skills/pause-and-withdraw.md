---
name: pause-and-withdraw
summary: Stop the agent and take funds out, signed by the owner.
---
# Pause and withdraw

1. Pause is an owner action: the owner signs `setPaused(true)` with one owner WOTS+ leaf (Manual mode, or `superstes` CLI with the owner key file).
2. A paused account refuses every agent trade on-chain. Pausing never blocks the owner.
3. Withdraw is owner-signed too: token, amount, recipient. The relayer only pays gas.
4. Confirm with `account_status`: paused flag, balances after.
