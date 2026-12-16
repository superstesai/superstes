// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title WotsVerifier
/// @notice WOTS+ one-time signatures over keccak256, n = 32 bytes, w = 16, len1 = 64, len2 = 3 (67 chains).
/// Exact spec: docs/SPEC.md. Summary:
///   digits     d[0..63]  = the 64 nibbles of the 32-byte message, high nibble first
///              csum      = sum(15 - d[i]) for i < 64           (0 ..= 960, fits in 3 nibbles)
///              d[64..66] = csum >> 8, (csum >> 4) & 15, csum & 15
///   mask(i, j) = keccak256(pubSeed ++ uint256(i << 8 | j))
///   F_ij(x)    = keccak256(pubSeed ++ (x xor mask(i, j)))      one step of chain i from position j to j + 1
///   sig[i]     = F applied to sk[i] for positions 0 .. d[i] - 1
///   pk[i]      = F applied to sig[i] for positions d[i] .. 14  (= chain end at position 15)
///   pkHash     = keccak256(pubSeed ++ pk[0] ++ ... ++ pk[66])
/// The checksum makes it impossible to raise a message digit without lowering a checksum digit, which would need a
/// hash pre-image (walking a chain backwards).
library WotsVerifier {
    uint256 internal constant LEN = 67;
    uint256 internal constant LEN1 = 64;
    uint256 internal constant W_MAX = 15;

    /// @notice Walk every chain of `sig` to its end and return the hash of the resulting public key.
    /// A signature is valid for `msgHash` under a key iff the returned value equals that key's pkHash.
    function pkHashFromSig(bytes32 msgHash, bytes32[67] calldata sig, bytes32 pubSeed) internal pure returns (bytes32 h) {
        assembly ("memory-safe") {
            let buf := mload(0x40) // pubSeed ++ 67 chain ends = 68 words
            mstore(buf, pubSeed)
            let scratch := add(buf, 2176) // 2 words: pubSeed ++ value
            mstore(scratch, pubSeed)
            let csum := 0
            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                let d
                switch lt(i, 64)
                case 1 {
                    d := and(shr(sub(252, mul(i, 4)), msgHash), 0xf)
                    csum := add(csum, sub(15, d))
                }
                default { d := and(shr(mul(sub(66, i), 4), csum), 0xf) }
                let x := calldataload(add(sig, mul(i, 32)))
                for { let j := d } lt(j, 15) { j := add(j, 1) } {
                    mstore(add(scratch, 32), or(shl(8, i), j))
                    let m := keccak256(scratch, 64)
                    mstore(add(scratch, 32), xor(x, m))
                    x := keccak256(scratch, 64)
                }
                mstore(add(buf, mul(add(i, 1), 32)), x)
            }
            h := keccak256(buf, 2176)
        }
    }

    /// @notice Hash of a full public key (used once, when a vault is created from its first key).
    function pkHash(bytes32 pubSeed, bytes32[67] calldata pk) internal pure returns (bytes32 h) {
        assembly ("memory-safe") {
            let buf := mload(0x40)
            mstore(buf, pubSeed)
            calldatacopy(add(buf, 32), pk, 2144)
            h := keccak256(buf, 2176)
        }
    }

    /// @notice The 67 base-16 digits a signature over `msgHash` reveals (for tests, tools and the site).
    function digits(bytes32 msgHash) internal pure returns (uint8[67] memory d) {
        uint256 csum;
        for (uint256 i; i < LEN1; ++i) {
            d[i] = uint8((uint256(msgHash) >> (252 - 4 * i)) & 0xf);
            csum += W_MAX - d[i];
        }
        d[64] = uint8((csum >> 8) & 0xf);
        d[65] = uint8((csum >> 4) & 0xf);
        d[66] = uint8(csum & 0xf);
    }
}
