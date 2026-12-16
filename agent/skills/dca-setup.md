---
name: dca-setup
summary: Set up a recurring buy (dollar-cost averaging) with on-chain caps.
---
# DCA setup

1. Ask for (or read from memory) the token, the amount and the interval: "buy $20 of NVDA every day".
2. Add a weekly cap and a stop: "never more than $100 a week, stop if NVDA drops 15% in a day".
3. Call `compile_rules` with the sentence. Show the POLICY card. Point at the caps: they are written into the contract.
4. The owner presses **Confirm policy**. Their owner key tree (64 one-time keys) is made on their device; only its public root is sent.
5. Fund it on the fork (`fund_on_fork`, e.g. 200 USDG) and run one tick (`run_tick`). Show the TRADE card: leaf, auth path, gas, tx.
6. Offer a schedule: `/schedule every day at 14:00 tick` (fork only).
