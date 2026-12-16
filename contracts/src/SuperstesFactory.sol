// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {SuperstesAccount} from "./SuperstesAccount.sol";

/// @title SuperstesFactory
/// @notice Deploys agent accounts with CREATE2 and keeps the public registry the agents board reads.
/// Anyone may create an account; the account obeys only its own two key trees. The salt is mixed with the owner root,
/// so nobody can take an address meant for another owner.
contract SuperstesFactory {
    address[] public accounts;
    mapping(address => bool) public isAccount;

    event AccountCreated(address indexed account, bytes32 indexed ownerRoot, bytes32 agentRoot, uint256 index);

    function create(
        bytes32 salt,
        SuperstesAccount.KeyTree calldata agent,
        SuperstesAccount.KeyTree calldata owner,
        SuperstesAccount.Policy calldata p,
        address[] calldata tokens,
        uint24[] calldata fees
    ) external returns (address account) {
        account = address(new SuperstesAccount{salt: keccak256(abi.encode(owner.root, salt))}(agent, owner, p, tokens, fees));
        isAccount[account] = true;
        accounts.push(account);
        emit AccountCreated(account, owner.root, agent.root, accounts.length - 1);
    }

    function predict(
        bytes32 salt,
        SuperstesAccount.KeyTree calldata agent,
        SuperstesAccount.KeyTree calldata owner,
        SuperstesAccount.Policy calldata p,
        address[] calldata tokens,
        uint24[] calldata fees
    ) external view returns (address) {
        bytes32 initHash = keccak256(abi.encodePacked(type(SuperstesAccount).creationCode, abi.encode(agent, owner, p, tokens, fees)));
        return address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), keccak256(abi.encode(owner.root, salt)), initHash))))
        );
    }

    function count() external view returns (uint256) {
        return accounts.length;
    }

    function page(uint256 start, uint256 n) external view returns (address[] memory out) {
        uint256 len = accounts.length;
        if (start >= len) return out;
        if (n > len - start) n = len - start;
        out = new address[](n);
        for (uint256 i; i < n; ++i) out[i] = accounts[start + i];
    }
}
