// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {OffMiner} from "../src/OffMiner.sol";
import {OffmFeeShare} from "../src/OffmFeeShare.sol";
import {MockArbSys} from "../src/mocks/MockArbSys.sol";

/// A plain ERC-20 standing in for the $OFFM launchpad token.
contract MockOffm {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

contract OffmFeeShareTest is Test {
    OffMiner game;
    MockOffm offm;
    OffmFeeShare share;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");

    function setUp() public {
        vm.etch(address(100), type(MockArbSys).runtimeCode);
        vm.roll(1_000);
        vm.warp(1_700_000_000);
        vm.prank(owner);
        game = new OffMiner(owner, 60);
        offm = new MockOffm();
        share = new OffmFeeShare(address(offm), address(game));
        for (uint256 i; i < 3; ++i) {
            address a = [alice, bob, carol][i];
            offm.mint(a, 1_000_000 ether);
            vm.prank(a);
            offm.approve(address(share), type(uint256).max);
            vm.deal(a, 100 ether);
        }
    }

    function _stake(address who, uint256 a) internal {
        vm.prank(who);
        share.stake(a);
    }

    function _fund(uint256 a) internal {
        vm.deal(address(this), a);
        (bool ok,) = address(share).call{value: a}("");
        assertTrue(ok);
    }

    function _claim(address who) internal returns (uint256) {
        vm.prank(who);
        return share.claim();
    }

    /// Plays one full round on OffMiner so its treasury accrues ETH.
    function _playRound(uint256 perTile) internal {
        vm.prank(alice);
        game.deploy{value: perTile * 30}((1 << 30) - 1, perTile);
        (OffMiner.Round memory r,,) = game.getRound(game.currentRoundId());
        vm.warp(r.end);
        game.crank();
        vm.roll(block.number + 2);
        game.crank();
    }

    // ------------------------------------------------------------ tests

    function test_oneStakerGetsTheWholeStream() public {
        _stake(alice, 1000 ether);
        _fund(1 ether);
        vm.warp(block.timestamp + 7 days);
        uint256 got = _claim(alice);
        assertApproxEqAbs(got, 1 ether, 1e6, "all of it, less rounding dust");
        assertLe(got, 1 ether);
    }

    function test_streamsOverSevenDays() public {
        _stake(alice, 1000 ether);
        _fund(7 ether);
        vm.warp(block.timestamp + 1 days);
        assertApproxEqAbs(share.earned(alice), 1 ether, 1e6, "one seventh after one day");
    }

    function test_proRataByStake() public {
        _stake(alice, 300 ether);
        _stake(bob, 100 ether);
        _fund(4 ether);
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(_claim(alice), 3 ether, 1e6);
        assertApproxEqAbs(_claim(bob), 1 ether, 1e6);
    }

    function test_lateStakerEarnsOnlyForTimeStaked() public {
        _stake(alice, 100 ether);
        _fund(7 ether);
        vm.warp(block.timestamp + 6 days); // alice alone for 6 days: 6 ETH
        _stake(bob, 100 ether); // the last day is shared: 0.5 each
        vm.warp(block.timestamp + 1 days);
        assertApproxEqAbs(_claim(alice), 6.5 ether, 1e6);
        assertApproxEqAbs(_claim(bob), 0.5 ether, 1e6);
    }

    function test_stakingJustBeforeADepositDoesNotSweepIt() public {
        _stake(alice, 100 ether);
        vm.warp(block.timestamp + 1 days);
        _stake(bob, 10_000 ether); // a whale arrives right before the deposit
        _fund(7 ether);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(bob);
        share.unstake(10_000 ether); // and leaves an hour later
        uint256 bobGot = _claim(bob);
        assertLt(bobGot, 0.05 ether, "an hour of a 7-day stream, not the deposit");
    }

    function test_ethWhileNobodyStakesIsQueuedThenStreamed() public {
        _fund(7 ether);
        vm.warp(block.timestamp + 2 days); // 2 ETH streamed to nobody: queued (booked on the next interaction)
        vm.recordLogs();
        _stake(alice, 100 ether); // books the 2 ETH as queued and streams it again from now
        assertEq(share.queued(), 0);
        assertEq(share.periodFinish(), block.timestamp + 7 days);
        assertApproxEqAbs(share.ethPerSecond() * 7 days, 7 ether, 1e7, "2 queued + 5 still to stream, over 7 days");
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(_claim(alice), 7 ether, 1e6, "the queued part is streamed again, nothing is lost");
    }

    function test_newDepositRollsTheRestIntoTheStream() public {
        _stake(alice, 100 ether);
        _fund(7 ether);
        vm.warp(block.timestamp + 3 days);
        _fund(3 ether);
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(_claim(alice), 10 ether, 1e6);
    }

    function test_unstakeAnyTimeReturnsTokens() public {
        _stake(alice, 500 ether);
        vm.prank(alice);
        share.unstake(200 ether);
        assertEq(offm.balanceOf(alice), 1_000_000 ether - 300 ether);
        assertEq(share.totalStaked(), 300 ether);
        vm.prank(alice);
        vm.expectRevert(OffmFeeShare.BadAmount.selector);
        share.unstake(301 ether);
    }

    function test_claimWithNothingReverts() public {
        _stake(alice, 1 ether);
        vm.expectRevert(OffmFeeShare.NothingToClaim.selector);
        _claim(alice);
    }

    function test_offMinerTreasuryFlowsInThroughPull() public {
        _stake(bob, 1000 ether);
        _playRound(0.001 ether); // 0.03 ETH deployed; fee 10%, half to the in-game Vault (empty, so all to treasury)
        uint256 accrued = game.treasuryEth();
        assertGt(accrued, 0);
        vm.prank(owner);
        game.setTreasury(address(share));
        vm.prank(carol); // anyone can pull
        share.pull();
        assertEq(game.treasuryEth(), 0);
        assertEq(address(share).balance, accrued);
        assertEq(share.totalReceived(), accrued);
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(_claim(bob), accrued, 1e6);
    }

    function test_offMinerWithdrawTreasuryAlsoPaysIn() public {
        _stake(bob, 1000 ether);
        _playRound(0.001 ether);
        vm.prank(owner);
        game.setTreasury(address(share));
        uint256 accrued = game.treasuryEth();
        game.withdrawTreasury(); // the same call, made on OffMiner directly
        assertEq(share.totalReceived(), accrued);
    }

    function test_noOwnerFunctions() public view {
        // Only these state-changing entry points exist: stake, unstake, claim, pull, receive.
        assertEq(share.DURATION(), 7 days);
        assertEq(share.token(), address(offm));
        assertEq(address(share.miner()), address(game));
    }

    function testFuzz_neverPaysMoreThanItReceived(uint96 a, uint96 b, uint96 f1, uint96 f2, uint32 dt1, uint32 dt2) public {
        uint256 sa = bound(a, 1, 1_000_000 ether);
        uint256 sb = bound(b, 1, 1_000_000 ether);
        _stake(alice, sa);
        _fund(bound(f1, 0, 50 ether));
        vm.warp(block.timestamp + bound(dt1, 0, 10 days));
        _stake(bob, sb);
        _fund(bound(f2, 0, 50 ether));
        vm.warp(block.timestamp + bound(dt2, 0, 20 days));
        uint256 owedNow = share.earned(alice) + share.earned(bob);
        assertLe(owedNow + share.queued() + share.totalPaid(), share.totalReceived(), "solvent");
        if (share.earned(alice) != 0) _claim(alice);
        if (share.earned(bob) != 0) _claim(bob);
        assertLe(share.totalPaid(), share.totalReceived());
        assertGe(address(share).balance, 0);
    }
}
