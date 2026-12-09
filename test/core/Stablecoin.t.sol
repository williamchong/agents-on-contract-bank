// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ERC20Collateral} from "@openzeppelin/community-contracts/contracts/token/ERC20/extensions/ERC20Collateral.sol";
import {ERC20Freezable} from "@openzeppelin/community-contracts/contracts/token/ERC20/extensions/ERC20Freezable.sol";
import {ERC20Restricted} from "@openzeppelin/community-contracts/contracts/token/ERC20/extensions/ERC20Restricted.sol";
import {DailyLimit} from "../../contracts/core/DailyLimit.sol";
import {GeneralLedger} from "../../contracts/core/GeneralLedger.sol";
import {Roles} from "../../contracts/core/Roles.sol";
import {Stablecoin} from "../../contracts/core/Stablecoin.sol";
import {StablecoinReserve} from "../../contracts/core/StablecoinReserve.sol";
import {BankFixture} from "./BankFixture.sol";

/// @dev Checks the stablecoin and its reserve module against open questions 32 to 35 in docs/plan.md:
/// conversion and redemption at par, the mint guard on the custodian's confirmed reserve with the buffer
/// as its headroom, the daily issuance cap, the custodian's returns, the buffer and its target, and the
/// freezes, pause and limits the stablecoin shares with the deposit token.
contract StablecoinTest is BankFixture {
    address dealer = _staff("dealer");
    address controller = _staff("controller");
    address support = _staff("support");
    uint256 statements;
    uint256 returnCount;

    function setUp() public override {
        super.setUp();
        _grantStaff(dealer, Roles.TREASURY);
        _grantStaff(controller, Roles.FINANCE);
        _grantStaff(support, Roles.SUPPORT);
    }

    // Conversion

    function test_Convert_DestroysDepositsAgainstSettlementAndIssuesAtPar() public {
        _fundBuffer();
        int256 settlement = ledger.balanceOf(GeneralLedger.Account.Settlement);
        uint256 deposits = token.totalSupply();
        uint256 recorded = reserve.recordedReserve();

        bytes32 ref = _convert(alice, 10_000 * HKD);

        assertEq(stablecoin.balanceOf(alice), 10_000 * HKD);
        assertEq(token.balanceOf(alice), 90_000 * HKD);
        assertEq(token.totalSupply(), deposits - 10_000 * HKD, "the deposit tokens are destroyed");
        assertEq(ledger.balanceOf(GeneralLedger.Account.Settlement), settlement - int256(10_000 * HKD), "paid to the reserve");
        assertEq(reserve.recordedReserve(), recorded + 10_000 * HKD);
        assertTrue(ref != 0);
        _assertReserveBooks();
    }

    function test_Convert_RefusedBeforeTheCustodianConfirmsAnyReserve() public {
        vm.startPrank(alice);
        token.approve(address(reserve), HKD);
        vm.expectRevert(abi.encodeWithSelector(ERC20Collateral.ERC20ExpiredCollateral.selector, 0, RESERVE_MAX_AGE));
        reserve.convert(HKD);
        vm.stopPrank();
    }

    /// @dev Funds in transit are issued against the buffer: once they would exceed it the guard refuses, and
    /// the whole conversion is undone, the deposits destroyed included.
    function test_Convert_RefusedOnceFundsInTransitWouldExceedTheBuffer() public {
        _fundBuffer();
        _convert(alice, BUFFER_TARGET / 2);
        uint256 deposits = token.totalSupply();
        vm.startPrank(otherCustomers);
        token.approve(address(reserve), BUFFER_TARGET / 2 + 1);
        vm.expectRevert(abi.encodeWithSelector(ERC20Collateral.ERC20ExceededSupply.selector, BUFFER_TARGET + 1, BUFFER_TARGET));
        reserve.convert(BUFFER_TARGET / 2 + 1);
        vm.stopPrank();
        assertEq(token.totalSupply(), deposits, "nothing destroyed");
        assertEq(stablecoin.headroom(), BUFFER_TARGET / 2);
    }

    function test_Convert_TheCustodiansConfirmationRestoresTheBuffer() public {
        _fundBuffer();
        _convert(otherCustomers, BUFFER_TARGET);
        assertEq(stablecoin.headroom(), 0);
        _confirmReserve();
        assertEq(stablecoin.headroom(), BUFFER_TARGET);
        _convert(otherCustomers, BUFFER_TARGET);
        assertEq(stablecoin.totalSupply(), 2 * BUFFER_TARGET);
    }

    function test_Convert_RefusedOnceTheConfirmationIsStale() public {
        _fundBuffer();
        _convert(alice, HKD);
        (, uint48 confirmedAt) = stablecoin.collateral();
        vm.warp(uint256(confirmedAt) + RESERVE_MAX_AGE + 1);
        assertTrue(stablecoin.isStale());
        assertEq(stablecoin.headroom(), 0);
        vm.startPrank(bob);
        token.approve(address(reserve), HKD);
        vm.expectRevert(
            abi.encodeWithSelector(ERC20Collateral.ERC20ExpiredCollateral.selector, confirmedAt, confirmedAt + RESERVE_MAX_AGE)
        );
        reserve.convert(HKD);
        vm.stopPrank();
        // Redemption at par works throughout.
        vm.prank(alice);
        reserve.redeem(HKD);
        assertEq(stablecoin.balanceOf(alice), 0);
    }

    function test_Convert_WithinTheDailyIssuanceCap() public {
        _govern(address(reserve), abi.encodeCall(StablecoinReserve.setIssuanceCap, (1_000 * HKD)));
        _fundBuffer();
        _convert(alice, 600 * HKD);
        vm.startPrank(bob);
        token.approve(address(reserve), 500 * HKD);
        vm.expectRevert(abi.encodeWithSelector(DailyLimit.DailyLimitExceeded.selector, bytes32(0), 500 * HKD, 400 * HKD));
        reserve.convert(500 * HKD);
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        _confirmReserve();
        _convert(bob, 500 * HKD);
        assertEq(reserve.issuanceAvailable(), 500 * HKD);
    }

    function test_Convert_RefusedWhenTheSettlementAccountCannotCoverIt() public {
        _govern(address(reserve), abi.encodeCall(StablecoinReserve.setIssuanceCap, (20_000_000 * HKD)));
        _fundBuffer();
        _moveSettlement(-ledger.balanceOf(GeneralLedger.Account.Settlement) + int256(100 * HKD));
        vm.startPrank(alice);
        token.approve(address(reserve), 200 * HKD);
        vm.expectRevert(abi.encodeWithSelector(GeneralLedger.NegativeAsset.selector, GeneralLedger.Account.Settlement, -int256(100 * HKD)));
        reserve.convert(200 * HKD);
        vm.stopPrank();
    }

    function test_Convert_RefusesZero() public {
        vm.prank(alice);
        vm.expectRevert(StablecoinReserve.ZeroAmount.selector);
        reserve.convert(0);
    }

    // Redemption

    function test_Redeem_CreatesDepositsAtOnceAgainstFundsDueFromTheReserve() public {
        _fundBuffer();
        _convert(alice, 10_000 * HKD);
        int256 settlement = ledger.balanceOf(GeneralLedger.Account.Settlement);
        uint256 recorded = reserve.recordedReserve();

        vm.prank(alice);
        bytes32 ref = reserve.redeem(4_000 * HKD);

        assertEq(stablecoin.balanceOf(alice), 6_000 * HKD);
        assertEq(token.balanceOf(alice), 94_000 * HKD, "credited at par at once");
        assertEq(ledger.balanceOf(GeneralLedger.Account.DueFromReserve), int256(4_000 * HKD));
        assertEq(ledger.balanceOf(GeneralLedger.Account.Settlement), settlement, "not yet back");
        assertEq(reserve.recordedReserve(), recorded, "the reserve falls when the custodian returns it");
        assertEq(uint8(reserve.movement(ref).status), uint8(StablecoinReserve.Status.Due));
        _assertReserveBooks();
    }

    function test_Return_BooksTheFundsBackOnceAndForTheAmountBurned() public {
        _fundBuffer();
        _convert(alice, 10_000 * HKD);
        vm.prank(alice);
        bytes32 ref = reserve.redeem(4_000 * HKD);
        int256 settlement = ledger.balanceOf(GeneralLedger.Account.Settlement);
        uint256 recorded = reserve.recordedReserve();

        StablecoinReserve.ReturnConfirmation memory more = _returnConfirmation(ref, 4_000 * HKD + 1);
        bytes memory moreSig = _signP256(custodianKey, reserve.hashReturnConfirmation(more));
        vm.expectRevert(abi.encodeWithSelector(StablecoinReserve.UnknownRelease.selector, ref, 4_000 * HKD + 1));
        reserve.confirmReturn(more, moreSig);

        _return(ref, 4_000 * HKD);
        assertEq(ledger.balanceOf(GeneralLedger.Account.DueFromReserve), 0);
        assertEq(ledger.balanceOf(GeneralLedger.Account.Settlement), settlement + int256(4_000 * HKD));
        assertEq(reserve.recordedReserve(), recorded - 4_000 * HKD);
        _assertReserveBooks();

        StablecoinReserve.ReturnConfirmation memory again = _returnConfirmation(ref, 4_000 * HKD);
        bytes memory againSig = _signP256(custodianKey, reserve.hashReturnConfirmation(again));
        vm.expectRevert(abi.encodeWithSelector(StablecoinReserve.UnknownRelease.selector, ref, 4_000 * HKD));
        reserve.confirmReturn(again, againSig);
    }

    function test_Return_OnlyTheCustodiansSignature() public {
        _fundBuffer();
        _convert(alice, HKD);
        vm.prank(alice);
        bytes32 ref = reserve.redeem(HKD);
        StablecoinReserve.ReturnConfirmation memory m = _returnConfirmation(ref, HKD);
        bytes memory sig = _signP256(clearingKey, reserve.hashReturnConfirmation(m));
        vm.expectRevert(StablecoinReserve.InvalidPartnerSignature.selector);
        reserve.confirmReturn(m, sig);
    }

    // The custodian's reserve statement

    function test_Statement_ComparedWithTheReserveRecordedAtItsDate() public {
        _fundBuffer();
        StablecoinReserve.Confirmed memory c = reserve.confirmed();
        assertTrue(c.matched);
        assertEq(c.reserve, BUFFER_TARGET);
        (uint256 reported, uint48 at) = stablecoin.collateral();
        assertEq(reported, BUFFER_TARGET);
        assertEq(at, c.asOf);
    }

    /// @dev A mismatch is marked for finance to report, and the guard still takes the custodian's figure.
    function test_Statement_MismatchMarkedAndTheCustodiansFigureReported() public {
        _fundBuffer();
        vm.warp(block.timestamp + 1 minutes);
        _acceptStatement(BUFFER_TARGET - 1, block.timestamp - 1, custodianKey);
        StablecoinReserve.Confirmed memory c = reserve.confirmed();
        assertFalse(c.matched);
        assertEq(c.recorded, BUFFER_TARGET);
        (uint256 reported, ) = stablecoin.collateral();
        assertEq(reported, BUFFER_TARGET - 1);
    }

    function test_Statement_InOrderAndDatedBeforeThisBlock() public {
        _fundBuffer();
        uint256 last = reserve.confirmed().asOf;
        vm.warp(block.timestamp + 1 minutes);
        StablecoinReserve.ReserveStatement memory future = _statement(BUFFER_TARGET, block.timestamp);
        bytes memory sig = _signP256(custodianKey, reserve.hashReserveStatement(future));
        vm.expectRevert(abi.encodeWithSelector(StablecoinReserve.FutureStatement.selector, block.timestamp));
        reserve.acceptStatement(future, sig);

        StablecoinReserve.ReserveStatement memory old = _statement(BUFFER_TARGET, last);
        sig = _signP256(custodianKey, reserve.hashReserveStatement(old));
        vm.expectRevert(abi.encodeWithSelector(StablecoinReserve.OutOfDateStatement.selector, last, last));
        reserve.acceptStatement(old, sig);

        StablecoinReserve.ReserveStatement memory replayed = _statement(BUFFER_TARGET, block.timestamp - 1);
        replayed.sequence = 1;
        sig = _signP256(custodianKey, reserve.hashReserveStatement(replayed));
        vm.expectRevert(abi.encodeWithSelector(StablecoinReserve.StaleStatement.selector, 1, 1));
        reserve.acceptStatement(replayed, sig);
    }

    function test_Statement_OnlyTheCustodiansSignature() public {
        vm.warp(block.timestamp + 1 minutes);
        StablecoinReserve.ReserveStatement memory m = _statement(BUFFER_TARGET, block.timestamp - 1);
        bytes memory sig = _signP256(clearingKey, reserve.hashReserveStatement(m));
        vm.expectRevert(StablecoinReserve.InvalidPartnerSignature.selector);
        reserve.acceptStatement(m, sig);
    }

    // The buffer

    function test_TopUp_PaysTheSettlementAccountIntoTheReserveSurplus() public {
        int256 settlement = ledger.balanceOf(GeneralLedger.Account.Settlement);
        _topUp(BUFFER_TARGET);
        assertEq(ledger.balanceOf(GeneralLedger.Account.Settlement), settlement - int256(BUFFER_TARGET));
        assertEq(ledger.balanceOf(GeneralLedger.Account.ReserveSurplus), int256(BUFFER_TARGET));
        assertEq(reserve.recordedReserve(), BUFFER_TARGET);
        _assertBooksBalance();
    }

    function test_TopUp_TreasuryInstructsAndFinanceApprovesOnce() public {
        vm.prank(controller);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, controller));
        reserve.instructTopUp(HKD);
        vm.prank(dealer);
        bytes32 ref = reserve.instructTopUp(HKD);
        vm.prank(dealer);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, dealer));
        reserve.approveTopUp(ref);
        vm.prank(controller);
        reserve.approveTopUp(ref);
        vm.prank(controller);
        vm.expectRevert(abi.encodeWithSelector(StablecoinReserve.NotAwaiting.selector, ref, StablecoinReserve.Status.Done));
        reserve.approveTopUp(ref);
    }

    function test_WithdrawExcess_OnlyAboveTheTargetAndReturnedAsARedemptionIs() public {
        _topUp(BUFFER_TARGET + 50_000 * HKD);
        bytes memory tooMuch = abi.encodeCall(StablecoinReserve.withdrawExcess, (50_000 * HKD + 1));
        bytes32 salt = _schedule(address(reserve), tooMuch, _quorum());
        vm.warp(block.timestamp + GOVERNANCE_DELAY);
        vm.expectRevert();
        timelock.execute(address(reserve), 0, tooMuch, bytes32(0), salt);

        _govern(address(reserve), abi.encodeCall(StablecoinReserve.withdrawExcess, (50_000 * HKD)));
        assertEq(ledger.balanceOf(GeneralLedger.Account.ReserveSurplus), int256(BUFFER_TARGET));
        assertEq(ledger.balanceOf(GeneralLedger.Account.DueFromReserve), int256(50_000 * HKD));
        _return(_lastRef(), 50_000 * HKD);
        assertEq(reserve.recordedReserve(), BUFFER_TARGET);
        _assertReserveBooks();
    }

    function test_WithdrawExcess_OnlyGovernance() public {
        vm.prank(dealer);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, dealer));
        reserve.withdrawExcess(HKD);
    }

    // The token

    function test_Mint_OnlyTheReserveModule() public {
        vm.prank(dealer);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, dealer));
        stablecoin.mint(dealer, HKD);
        vm.prank(dealer);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, dealer));
        stablecoin.reportReserve(1_000_000 * HKD, uint48(block.timestamp));
    }

    function test_SetLiveness_OnlyGovernance() public {
        vm.prank(dealer);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, dealer));
        stablecoin.setLiveness(1);
        _govern(address(stablecoin), abi.encodeCall(Stablecoin.setLiveness, (10 minutes)));
        assertEq(stablecoin.liveness(), 10 minutes);
    }

    function test_OnlyAdmittedCustomersHoldIt() public {
        _fundBuffer();
        _convert(alice, HKD);
        address stranger = makeAddr("stranger");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ERC20Restricted.ERC20UserRestricted.selector, stranger));
        stablecoin.transfer(stranger, HKD);
    }

    function test_ForcedTransferFromZero_Refused() public {
        vm.prank(address(disputes));
        vm.expectRevert(abi.encodeWithSelector(IERC20Errors.ERC20InvalidSender.selector, address(0)));
        stablecoin.forcedTransfer(address(0), alice, HKD);
    }

    /// @dev Stablecoin moved to someone else counts against the sender's limits, as a transfer of deposits does.
    function test_Transfer_CountsAgainstTheAppLimit() public {
        vm.prank(governance);
        limits.enrol(alice);
        _fundBuffer();
        _convert(alice, APP_LIMIT * 2);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(DailyLimit.DailyLimitExceeded.selector, bytes32(uint256(uint160(alice))), APP_LIMIT + 1, APP_LIMIT)
        );
        stablecoin.transfer(bob, APP_LIMIT + 1);
    }

    /// @dev Converting is moving money between two of the customer's own products, so it counts against no limit.
    function test_Convert_NotCountedAgainstTheAppLimit() public {
        vm.prank(governance);
        limits.enrol(alice);
        _fundBuffer();
        _convert(alice, APP_LIMIT * 2);
        assertEq(limits.appAvailable(alice), APP_LIMIT);
    }

    // Freezes and pause

    /// @dev A hold freezes the current account, then the stablecoin for what it does not cover; the frozen
    /// holder's redemption is refused, and the reserve behind it is untouched.
    function test_Hold_ReachesTheStablecoinAndHoldsItsRedemption() public {
        _fundBuffer();
        _convert(alice, 60_000 * HKD);
        vm.prank(support);
        holds.place(alice, 70_000 * HKD, Roles.SUPPORT, "suspected fraud");
        assertEq(token.getFrozenTokens(alice), 40_000 * HKD);
        assertEq(stablecoin.getFrozenTokens(alice), 30_000 * HKD);
        uint256 recorded = reserve.recordedReserve();

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(ERC20Freezable.ERC20InsufficientUnfrozenBalance.selector, alice, 30_000 * HKD + 1, 30_000 * HKD));
        reserve.redeem(30_000 * HKD + 1);
        vm.prank(alice);
        reserve.redeem(30_000 * HKD);
        assertEq(reserve.recordedReserve(), recorded, "frozen tokens stay backed");
    }

    function test_Pause_StopsConversionRedemptionAndTransfers() public {
        _fundBuffer();
        _convert(alice, 2 * HKD);
        _pauseBank();
        vm.startPrank(alice);
        token.approve(address(reserve), HKD);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        reserve.convert(HKD);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        reserve.redeem(HKD);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        stablecoin.transfer(bob, HKD);
        vm.stopPrank();
    }

    /// @dev Over any run of conversions, redemptions, returns, top-ups and statements, supply never exceeds the
    /// confirmed reserve, the reserve surplus plus funds due back is the reserve recorded less the supply, the
    /// custodian never returns more than was released, and the books balance.
    function testFuzz_SupplyWithinTheConfirmedReserveAndBooksBalance(uint8[12] calldata ops, uint32[12] calldata amounts) public {
        _fundBuffer();
        bytes32[] memory due = new bytes32[](ops.length);
        uint256[] memory dueAmount = new uint256[](ops.length);
        uint256 dues;
        for (uint256 i = 0; i < ops.length; ++i) {
            address who = ops[i] % 2 == 0 ? alice : bob;
            uint256 op = (ops[i] / 2) % 5;
            uint256 amount = bound(amounts[i], 1, 100_000 * HKD);
            if (op == 0) {
                if (amount <= stablecoin.headroom() && amount <= token.available(who) && amount <= reserve.issuanceAvailable()) {
                    _convert(who, amount);
                }
            } else if (op == 1) {
                amount = bound(amounts[i], 0, stablecoin.balanceOf(who));
                if (amount > 0) {
                    vm.prank(who);
                    due[dues] = reserve.redeem(amount);
                    dueAmount[dues++] = amount;
                }
            } else if (op == 2) {
                if (dues > 0) {
                    --dues;
                    _return(due[dues], dueAmount[dues]);
                }
            } else if (op == 3) {
                _confirmReserve();
            } else {
                vm.warp(block.timestamp + bound(amounts[i], 1, 3 days));
            }
            (uint256 confirmedReserve, ) = stablecoin.collateral();
            assertLe(stablecoin.totalSupply(), confirmedReserve, "supply within the confirmed reserve");
            _assertReserveBooks();
        }
    }

    // Helpers

    /// @dev Treasury tops the buffer up to its target and the custodian confirms it.
    function _fundBuffer() private {
        _topUp(BUFFER_TARGET);
        _confirmReserve();
    }

    function _topUp(uint256 amount) private {
        vm.prank(dealer);
        bytes32 ref = reserve.instructTopUp(amount);
        vm.prank(controller);
        reserve.approveTopUp(ref);
    }

    function _convert(address who, uint256 amount) private returns (bytes32 ref) {
        vm.startPrank(who);
        token.approve(address(reserve), amount);
        ref = reserve.convert(amount);
        vm.stopPrank();
    }

    /// @dev The custodian confirms the reserve recorded a minute ago, as an honest statement would.
    function _confirmReserve() private {
        vm.warp(block.timestamp + 1 minutes);
        uint256 asOf = block.timestamp - 1;
        _acceptStatement(reserve.recordedAt(uint48(asOf)), asOf, custodianKey);
    }

    function _acceptStatement(uint256 amount, uint256 asOf, uint256 key) private {
        StablecoinReserve.ReserveStatement memory m = _statement(amount, asOf);
        reserve.acceptStatement(m, _signP256(key, reserve.hashReserveStatement(m)));
    }

    function _statement(uint256 amount, uint256 asOf) private returns (StablecoinReserve.ReserveStatement memory) {
        uint256 sequence = ++statements;
        return
            StablecoinReserve.ReserveStatement(
                keccak256(abi.encode("reserve statement", sequence)),
                sequence,
                amount,
                asOf,
                keccak256(abi.encode("reserve document", sequence))
            );
    }

    function _return(bytes32 ref, uint256 amount) private {
        StablecoinReserve.ReturnConfirmation memory m = _returnConfirmation(ref, amount);
        reserve.confirmReturn(m, _signP256(custodianKey, reserve.hashReturnConfirmation(m)));
    }

    function _returnConfirmation(bytes32 ref, uint256 amount) private returns (StablecoinReserve.ReturnConfirmation memory) {
        return StablecoinReserve.ReturnConfirmation(ref, amount, block.timestamp, keccak256(abi.encode("return", ++returnCount)));
    }

    function _lastRef() private view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(reserve), reserve.operationCount()));
    }

    /// @dev The ledger carries only the bank's own: the surplus and funds due back are the reserve recorded
    /// less the stablecoin outstanding.
    function _assertReserveBooks() private view {
        int256 surplus = ledger.balanceOf(GeneralLedger.Account.ReserveSurplus);
        int256 dueBack = ledger.balanceOf(GeneralLedger.Account.DueFromReserve);
        assertEq(surplus + dueBack, int256(reserve.recordedReserve()) - int256(stablecoin.totalSupply()), "reserve books");
        _assertBooksBalance();
    }
}
