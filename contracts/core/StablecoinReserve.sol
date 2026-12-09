// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Checkpoints} from "@openzeppelin/contracts/utils/structs/Checkpoints.sol";
import {DailyLimit} from "./DailyLimit.sol";
import {DepositToken} from "./DepositToken.sol";
import {GeneralLedger} from "./GeneralLedger.sol";
import {PartnerKeys, Partners} from "./PartnerKeys.sol";
import {Stablecoin} from "./Stablecoin.sol";

/// @dev The stablecoin reserve module: conversion between deposits and the stablecoin at par, and the
/// bank's bookkeeping of the reserve at the custodian, which stays in its own book outside the ledger.
///
/// A customer converts by allowing the module their deposit tokens: it destroys them against the
/// settlement account, which pays the reserve through the clearing system, and issues the stablecoin,
/// within the daily issuance cap and the mint guard. A redemption destroys the stablecoin and creates the
/// deposit tokens at once against funds due from the reserve, which the custodian returns under its
/// standing instruction by a signed return confirmation, once and for the redemption's exact amount.
/// Treasury tops up the buffer with finance's approval, and governance alone withdraws reserve above the
/// stablecoin outstanding plus the buffer target, returned as a redemption's is.
///
/// The module records the reserve as each movement happens, keeping its history by block time. The
/// custodian's signed reserve statement is compared with the reserve recorded at its date, and its figure
/// reported to the stablecoin's mint guard. The ledger carries only the bank's own: the reserve surplus plus
/// funds due from the reserve always equal the reserve recorded less the stablecoin outstanding. Anyone may
/// relay the custodian's messages, as their authority is the signature alone. See open questions 32, 33
/// and 35 in docs/plan.md.
contract StablecoinReserve is EIP712, AccessManaged {
    using SafeCast for uint256;
    using SafeCast for int256;
    using Checkpoints for Checkpoints.Trace208;
    using DailyLimit for DailyLimit.Limiter;

    enum Status {
        None,
        Instructed,
        Due,
        Done
    }

    /// @dev Money on its way between the bank and the reserve: a top-up instructed, or reserve released by a
    /// redemption or a withdrawal of excess and due back from the custodian.
    struct Movement {
        uint256 amount;
        Status status;
    }

    /// @dev The custodian's statement of the reserve it holds for the stablecoin at `asOf`, apart from the
    /// bank's own securities.
    struct ReserveStatement {
        bytes32 statementId;
        uint256 sequence;
        uint256 closingBalance;
        uint256 asOf;
        bytes32 documentHash;
    }

    /// @dev The custodian has returned reserve released under `ref` to the bank's settlement account.
    struct ReturnConfirmation {
        bytes32 ref;
        uint256 amount;
        uint256 settledAt;
        bytes32 documentHash;
    }

    struct Confirmed {
        uint256 reserve;
        uint256 recorded;
        uint256 asOf;
        uint256 sequence;
        bool matched;
    }

    bytes32 private constant RESERVE_STATEMENT_TYPEHASH =
        keccak256("ReserveStatement(bytes32 statementId,uint256 sequence,uint256 closingBalance,uint256 asOf,bytes32 documentHash)");
    bytes32 private constant RETURN_CONFIRMATION_TYPEHASH =
        keccak256("ReturnConfirmation(bytes32 ref,uint256 amount,uint256 settledAt,bytes32 documentHash)");

    GeneralLedger public immutable ledger;
    DepositToken public immutable token;
    Stablecoin public immutable stablecoin;
    PartnerKeys public immutable partners;

    uint256 public issuanceCap;
    uint256 public bufferTarget;
    uint256 public operationCount;
    /// @dev The last statement's figure, date and number; what was recorded at its date and whether they
    /// matched follow from the reserve's history.
    uint256 private _confirmedReserve;
    uint256 private _confirmedAt;
    uint256 private _confirmedSequence;
    Checkpoints.Trace208 private _recorded;
    DailyLimit.Limiter private _issued;
    mapping(bytes32 ref => Movement) private _movements;

    event Converted(bytes32 indexed ref, address indexed holder, uint256 amount);
    event Redeemed(bytes32 indexed ref, address indexed holder, uint256 amount);
    /// @dev Funds the settlement account pays to the reserve, which the clearing system carries.
    event ReserveFunded(bytes32 indexed ref, uint256 amount);
    /// @dev Reserve released and due back from the custodian.
    event ReserveReleased(bytes32 indexed ref, uint256 amount);
    event ReserveReturned(bytes32 indexed ref, uint256 amount, uint256 settledAt, bytes32 documentHash);
    event TopUpInstructed(bytes32 indexed ref, uint256 amount);
    event ExcessWithdrawn(bytes32 indexed ref, uint256 amount);
    event ReserveStatementAccepted(
        bytes32 indexed statementId,
        uint256 sequence,
        uint256 reserve,
        uint256 recorded,
        uint256 asOf,
        bool matched,
        bytes32 documentHash
    );
    event IssuanceCapSet(uint256 cap);
    event BufferTargetSet(uint256 target);

    error ZeroAmount();
    error NotAwaiting(bytes32 ref, Status status);
    error UnknownRelease(bytes32 ref, uint256 amount);
    error InvalidPartnerSignature();
    error StaleStatement(uint256 sequence, uint256 latest);
    error FutureStatement(uint256 asOf);
    error OutOfDateStatement(uint256 asOf, uint256 latest);
    error BelowBufferTarget(int256 surplusAfter, uint256 target);

    constructor(
        address manager,
        GeneralLedger ledger_,
        Stablecoin stablecoin_,
        PartnerKeys partners_,
        uint256 issuanceCap_,
        uint256 bufferTarget_
    ) EIP712("StablecoinReserve", "1") AccessManaged(manager) {
        ledger = ledger_;
        token = ledger_.token();
        stablecoin = stablecoin_;
        partners = partners_;
        issuanceCap = issuanceCap_;
        bufferTarget = bufferTarget_;
    }

    // Views

    function movement(bytes32 ref) external view returns (Movement memory) {
        return _movements[ref];
    }

    /// @dev The custodian's last reserve statement, and the reserve recorded at its date.
    function confirmed() external view returns (Confirmed memory) {
        uint256 recorded = _recorded.upperLookupRecent(_confirmedAt.toUint48());
        return Confirmed(_confirmedReserve, recorded, _confirmedAt, _confirmedSequence, _confirmedReserve == recorded);
    }

    /// @dev The reserve recorded now: funds sent to it less funds returned from it.
    function recordedReserve() public view returns (uint256) {
        return _recorded.latest();
    }

    /// @dev The reserve recorded as it stood at the end of block time `timestamp`.
    function recordedAt(uint48 timestamp) external view returns (uint256) {
        return _recorded.upperLookupRecent(timestamp);
    }

    /// @dev What may still be issued today under the daily issuance cap.
    function issuanceAvailable() external view returns (uint256) {
        return _issued.available(0, issuanceCap);
    }

    // Customers, from their own devices

    /// @dev Converts `amount` of the caller's deposit tokens to stablecoin at par. The caller allows the
    /// module the amount first, in the same batch.
    function convert(uint256 amount) external returns (bytes32 ref) {
        if (amount == 0) revert ZeroAmount();
        _issued.consume(0, amount, issuanceCap);
        ref = _nextRef();
        token.transferFrom(msg.sender, address(this), amount);
        ledger.postWithBurn(address(this), amount, _line(GeneralLedger.Account.Settlement, -amount.toInt256()), ref);
        _record(recordedReserve() + amount);
        stablecoin.mint(msg.sender, amount);
        emit Converted(ref, msg.sender, amount);
        emit ReserveFunded(ref, amount);
    }

    /// @dev Redeems `amount` of the caller's stablecoin to deposit tokens at par, at once. A frozen holder's
    /// stablecoin cannot be burned, so their redemption is refused, with the freeze named.
    function redeem(uint256 amount) external returns (bytes32 ref) {
        if (amount == 0) revert ZeroAmount();
        ref = _nextRef();
        stablecoin.burn(msg.sender, amount);
        ledger.postWithMint(msg.sender, amount, _line(GeneralLedger.Account.DueFromReserve, amount.toInt256()), ref);
        _release(ref, amount);
        emit Redeemed(ref, msg.sender, amount);
    }

    // Treasury, finance and governance

    function instructTopUp(uint256 amount) external restricted returns (bytes32 ref) {
        if (amount == 0) revert ZeroAmount();
        ref = _nextRef();
        _movements[ref] = Movement(amount, Status.Instructed);
        emit TopUpInstructed(ref, amount);
    }

    /// @dev Finance approves a top-up, which pays it from the settlement account into the reserve.
    function approveTopUp(bytes32 ref) external restricted {
        Movement storage m = _movements[ref];
        if (m.status != Status.Instructed) revert NotAwaiting(ref, m.status);
        m.status = Status.Done;
        uint256 amount = m.amount;
        _move(GeneralLedger.Account.Settlement, GeneralLedger.Account.ReserveSurplus, amount, ref);
        _record(recordedReserve() + amount);
        emit ReserveFunded(ref, amount);
    }

    /// @dev Governance withdraws reserve above the stablecoin outstanding plus the buffer target; the
    /// custodian returns it as it returns a redemption's.
    function withdrawExcess(uint256 amount) external restricted returns (bytes32 ref) {
        if (amount == 0) revert ZeroAmount();
        int256 left = ledger.balanceOf(GeneralLedger.Account.ReserveSurplus) - amount.toInt256();
        if (left < bufferTarget.toInt256()) revert BelowBufferTarget(left, bufferTarget);
        ref = _nextRef();
        _move(GeneralLedger.Account.ReserveSurplus, GeneralLedger.Account.DueFromReserve, amount, ref);
        _release(ref, amount);
        emit ExcessWithdrawn(ref, amount);
    }

    function setIssuanceCap(uint256 cap) external restricted {
        issuanceCap = cap;
        emit IssuanceCapSet(cap);
    }

    function setBufferTarget(uint256 target) external restricted {
        bufferTarget = target;
        emit BufferTargetSet(target);
    }

    // The custodian, relayed by anyone

    /// @dev Books reserve released under `ref` back in the settlement account, on the custodian's return
    /// confirmation, once and for the amount released.
    function confirmReturn(ReturnConfirmation calldata m, bytes calldata signature) external {
        if (!partners.verify(Partners.CUSTODIAN, hashReturnConfirmation(m), signature)) revert InvalidPartnerSignature();
        Movement storage r = _movements[m.ref];
        if (r.status != Status.Due || r.amount != m.amount) revert UnknownRelease(m.ref, m.amount);
        r.status = Status.Done;
        _move(GeneralLedger.Account.DueFromReserve, GeneralLedger.Account.Settlement, m.amount, m.ref);
        _record(recordedReserve() - m.amount);
        emit ReserveReturned(m.ref, m.amount, m.settledAt, m.documentHash);
    }

    /// @dev Accepts the custodian's reserve statement, in order, each dated before this block: compares it
    /// with the reserve recorded at its date and reports its figure to the mint guard. A mismatch posts
    /// nothing and is marked for finance to report; the guard still takes the custodian's figure, which it
    /// is trusted for.
    function acceptStatement(ReserveStatement calldata m, bytes calldata signature) external {
        if (m.sequence <= _confirmedSequence) revert StaleStatement(m.sequence, _confirmedSequence);
        if (m.asOf >= block.timestamp) revert FutureStatement(m.asOf);
        if (m.asOf <= _confirmedAt) revert OutOfDateStatement(m.asOf, _confirmedAt);
        if (!partners.verify(Partners.CUSTODIAN, hashReserveStatement(m), signature)) revert InvalidPartnerSignature();

        uint48 asOf = m.asOf.toUint48();
        uint256 recorded = _recorded.upperLookupRecent(asOf);
        bool matched = m.closingBalance == recorded;
        (_confirmedReserve, _confirmedAt, _confirmedSequence) = (m.closingBalance, m.asOf, m.sequence);
        stablecoin.reportReserve(m.closingBalance, asOf);
        emit ReserveStatementAccepted(m.statementId, m.sequence, m.closingBalance, recorded, m.asOf, matched, m.documentHash);
    }

    function hashReserveStatement(ReserveStatement calldata m) public view returns (bytes32) {
        return
            _hashTypedDataV4(
                keccak256(abi.encode(RESERVE_STATEMENT_TYPEHASH, m.statementId, m.sequence, m.closingBalance, m.asOf, m.documentHash))
            );
    }

    function hashReturnConfirmation(ReturnConfirmation calldata m) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(RETURN_CONFIRMATION_TYPEHASH, m.ref, m.amount, m.settledAt, m.documentHash)));
    }

    // Internal

    function _nextRef() private returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), ++operationCount));
    }

    function _release(bytes32 ref, uint256 amount) private {
        _movements[ref] = Movement(amount, Status.Due);
        emit ReserveReleased(ref, amount);
    }

    function _record(uint256 reserve) private {
        _recorded.push(block.timestamp.toUint48(), reserve.toUint208());
    }

    /// @dev Posts `amount` out of one account and into another, an entry that moves no tokens.
    function _move(GeneralLedger.Account from, GeneralLedger.Account to, uint256 amount, bytes32 ref) private {
        int128 line = amount.toInt256().toInt128();
        GeneralLedger.Line[] memory lines = new GeneralLedger.Line[](2);
        lines[0] = GeneralLedger.Line(from, -line);
        lines[1] = GeneralLedger.Line(to, line);
        ledger.post(lines, ref);
    }

    function _line(GeneralLedger.Account account, int256 amount) private pure returns (GeneralLedger.Line[] memory lines) {
        lines = new GeneralLedger.Line[](1);
        lines[0] = GeneralLedger.Line(account, amount.toInt128());
    }
}
