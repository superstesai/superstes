---
name: kill-test
summary: Prove the account cannot be drained with its public ECDSA key.
---
# Kill test

1. The demo account's relayer ECDSA private key is public on purpose (fork only).
2. `killtest_attempt` with mode `drain`: three real fork transactions signed with that key (transferFrom, withdraw without an owner signature, execute without an agent signature).
3. Mode `reuse` replays a real past signature (leaf already used); mode `random` sends a forged one.
4. Every attempt is a real transaction; show the KILL TEST card with the revert reason and the all-time counter.
