---
name: rotate-keys
summary: Replace an agent key tree before its one-time keys run out.
---
# Rotate keys

1. `leaves_left` shows agent keys left. At 10% left the account warns.
2. The server makes a new 1,024-leaf agent key tree; the owner signs `rotateAgent` with one owner leaf.
3. The old agent key stops working at once; nonce and caps stay.
4. Owner keys run out too (64 per tree): rotate the owner tree from the wallet when it gets low.
