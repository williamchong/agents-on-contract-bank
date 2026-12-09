// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ERC20Collateral} from "@openzeppelin/community-contracts/contracts/token/ERC20/extensions/ERC20Collateral.sol";
import {ERC20uRWA} from "@openzeppelin/community-contracts/contracts/token/ERC20/extensions/ERC20uRWA.sol";
import {CustomerLimits} from "./CustomerLimits.sol";
import {DepositToken} from "./DepositToken.sol";

/// @dev The stablecoin: one token is one Hong Kong dollar, counted in cents, backed by a reserve at the
/// custodian kept apart from the bank's books. Only the stablecoin reserve module creates or destroys it,
/// converting a customer's deposit balance at par, and reports the custodian's confirmed reserve to the
/// mint guard: `ERC20Collateral` refuses any issuance that would take supply above it, and all issuance once
/// it is older than the reserve statement maximum age, which governance sets. Freezes, forced transfers and
/// who may hold it follow ERC-7943 with the deposit token's allow-list, as the savings shares do, and it
/// follows the deposit token's pause. A customer's transfer of it to someone else counts against their daily
/// limits, as a transfer of deposits does. It pays no interest. See open questions 32 to 34 in docs/plan.md.
contract Stablecoin is ERC20, ERC20Collateral, ERC20uRWA, AccessManaged {
    DepositToken public immutable depositToken;
    CustomerLimits public immutable customerLimits;

    /// @dev The custodian's figure as the reserve module last reported it. The module keeps the statement it
    /// came from; the token keeps its own copy, as `ERC20Collateral` reads the figure from the token.
    uint256 private _reserve;
    uint48 private _reserveAt;
    uint48 private _liveness;

    event ReserveReported(uint256 reserve, uint48 asOf);
    event LivenessSet(uint48 liveness);

    constructor(
        address manager,
        DepositToken depositToken_,
        uint48 liveness_
    ) ERC20("Stablecoin HKD", "HKDS") ERC20Collateral(liveness_) AccessManaged(manager) {
        depositToken = depositToken_;
        customerLimits = depositToken_.customerLimits();
        // `liveness` is overridden to read this, so the base's own window is never read.
        _liveness = liveness_;
    }

    function decimals() public pure override returns (uint8) {
        return 2;
    }

    function mint(address to, uint256 amount) external restricted {
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external restricted {
        _burn(from, amount);
    }

    /// @dev The reserve the custodian confirmed at `asOf`, which the mint guard checks issuance against. Whoever
    /// may call this decides what may be issued, so only the reserve module, which checks the custodian's
    /// signature, holds the issuer role.
    function reportReserve(uint256 reserve, uint48 asOf) external restricted {
        _reserve = reserve;
        _reserveAt = asOf;
        emit ReserveReported(reserve, asOf);
    }

    function setLiveness(uint48 liveness_) external restricted {
        _liveness = liveness_;
        emit LivenessSet(liveness_);
    }

    function collateral() public view override returns (uint256 amount, uint48 timestamp) {
        return (_reserve, _reserveAt);
    }

    /// @dev The reserve statement maximum age, which governance sets, rather than the window fixed at deployment.
    function liveness() public view override returns (uint48) {
        return _liveness;
    }

    /// @dev Whether issuance would be refused now as the confirmed reserve has gone stale.
    function isStale() public view returns (bool) {
        (, uint48 timestamp) = collateral();
        return uint256(timestamp) + liveness() < clock();
    }

    /// @dev What may still be issued against the confirmed reserve: none once it is stale.
    function headroom() external view returns (uint256) {
        if (isStale()) return 0;
        (uint256 amount, ) = collateral();
        (, uint256 left) = Math.trySub(amount, totalSupply());
        return left;
    }

    function canTransact(address account) public view override returns (bool) {
        return depositToken.canTransact(account);
    }

    function setFrozenTokens(address account, uint256 amount) public override restricted returns (bool) {
        return super.setFrozenTokens(account, amount);
    }

    /// @dev A forced transfer from the zero address would create stablecoin outside the reserve module.
    function forcedTransfer(address from, address to, uint256 amount) public override restricted returns (bool) {
        if (from == address(0)) revert ERC20InvalidSender(address(0));
        return super.forcedTransfer(from, to, amount);
    }

    /// @dev Both hooks are covered by `restricted` on the public functions above.
    function _checkEnforcer(address, address, uint256) internal view override {}

    function _checkFreezer(address, uint256) internal view override {}

    /// @dev `ERC20uRWA._update` already checks `canSend` and `canReceive`, which are this check, so each
    /// external call to the deposit token's allow-list is made once.
    function _checkRestriction(address) internal view override {}

    /// @dev The mint guard runs after the mint, so a refused issuance undoes the whole conversion.
    function _update(address from, address to, uint256 amount) internal override(ERC20, ERC20Collateral, ERC20uRWA) {
        if (depositToken.paused()) revert Pausable.EnforcedPause();
        super._update(from, to, amount);
        if (from != address(0) && to != address(0) && !_isForcedTransfer()) customerLimits.countMovement(from, to, amount);
    }
}
