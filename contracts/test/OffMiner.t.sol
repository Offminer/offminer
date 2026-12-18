// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {OffMiner} from "../src/OffMiner.sol";
import {OffMinerToken} from "../src/OffMinerToken.sol";
import {MockArbSys} from "../src/mocks/MockArbSys.sol";
import {MockStockToken} from "../src/mocks/MockStockToken.sol";

/// Exposes settlement with a chosen seed, so tests can hit specific tiles, Lucky Strikes and Mother Lodes.
contract Harness is OffMiner {
    constructor(address t, uint64 d) OffMiner(t, d) {}

    function forceSettle(uint256 id, bytes32 seed) external {
        _settle(id, _rounds[id], seed);
        if (settleCursor == id) settleCursor = id + 1;
    }

    function setMinedRounds(uint256 n) external {
        minedRounds = n;
    }
}

contract OffMinerTest is Test {
    Harness game;
    OffMinerToken offm;
    address treasury = makeAddr("treasury");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    uint64 constant DUR = 60;

    function setUp() public {
        vm.etch(address(100), type(MockArbSys).runtimeCode);
        vm.roll(1_000);
        vm.warp(1_700_000_000);
        game = new Harness(treasury, DUR);
        offm = game.offm();
        vm.deal(alice, 100 ether);
        vm.deal(bob, 100 ether);
        vm.deal(carol, 100 ether);
    }

    // ------------------------------------------------------------ helpers

    function _deploy(address who, uint256 mask, uint256 perTile) internal {
        uint256 n;
        for (uint256 m = mask; m != 0; m &= m - 1) n++;
        vm.prank(who);
        game.deploy{value: perTile * n}(mask, perTile);
    }

    function _close() internal {
        (OffMiner.Round memory r,,) = game.getRound(game.currentRoundId());
        vm.warp(r.end);
        game.crank();
    }

    /// Finds a seed that makes `tile` win, with Lucky Strike and Mother Lode forced on or off.
    function _seedFor(uint256 tile, bool lucky, bool lode) internal pure returns (bytes32) {
        for (uint256 i; i < 2_000_000; ++i) {
            bytes32 s = keccak256(abi.encode("seed", i));
            if (uint256(s) % 30 != tile) continue;
            bool l = uint256(keccak256(abi.encode(s, uint256(2)))) % 4 == 0;
            if (l != lucky) continue;
            bool m = uint256(keccak256(abi.encode(s, uint256(1)))) % 625 == 0;
            if (m != lode) continue;
            return s;
        }
        revert("no seed");
    }

    function _ids(uint256 id) internal pure returns (uint256[] memory a) {
        a = new uint256[](1);
        a[0] = id;
    }

    // ------------------------------------------------------------ tests

    function test_constructorOpensRoundOne() public view {
        assertEq(game.currentRoundId(), 1);
        assertEq(game.settleCursor(), 1);
        assertEq(offm.minter(), address(game));
        assertEq(game.emission(), 50 ether);
        (OffMiner.Round memory r,,) = game.getRound(1);
        assertEq(r.end - r.start, DUR);
    }

    function test_deployRecordsStakes() public {
        _deploy(alice, 5, 0.01 ether); // tiles 0 and 2 (0b101)
        _deploy(bob, 1, 0.03 ether); // tile 0
        (OffMiner.Round memory r, uint256[30] memory totals, uint32[30] memory miners) = game.getRound(1);
        assertEq(r.totalDeployed, 0.05 ether);
        assertEq(r.miners, 2);
        assertEq(totals[0], 0.04 ether);
        assertEq(totals[2], 0.01 ether);
        assertEq(miners[0], 2);
        assertEq(miners[2], 1);
        assertEq(game.getStakes(1, alice)[0], 0.01 ether);
        assertEq(game.userRoundCount(alice), 1);
    }

    function test_deployRejectsBadInput() public {
        vm.startPrank(alice);
        vm.expectRevert(OffMiner.BadTiles.selector);
        game.deploy{value: 0}(0, 0.01 ether);
        vm.expectRevert(OffMiner.BadTiles.selector);
        game.deploy{value: 0.01 ether}(1 << 30, 0.01 ether);
        vm.expectRevert(OffMiner.BadAmount.selector);
        game.deploy{value: 0.00001 ether}(1, 0.00001 ether);
        vm.expectRevert(OffMiner.BadValue.selector);
        game.deploy{value: 0.01 ether}(3, 0.01 ether);
        vm.stopPrank();
    }

    function test_fullRoundThroughRealCrank() public {
        _deploy(alice, (1 << 30) - 1, 0.001 ether); // every tile: guaranteed winner
        _close();
        assertEq(game.currentRoundId(), 2);
        (OffMiner.Round memory r,,) = game.getRound(1);
        assertEq(r.targetBlock, block.number + 1);
        assertFalse(r.settled);

        // same block: not ready yet
        game.crank();
        (r,,) = game.getRound(1);
        assertFalse(r.settled);

        vm.roll(block.number + 2);
        game.crank();
        (r,,) = game.getRound(1);
        assertTrue(r.settled);
        assertEq(game.settleCursor(), 2);
        assertEq(r.winningDeployed, 0.001 ether);
        assertEq(r.pot, 0.027 ether); // 0.03 minus 10% fee

        uint256 before = alice.balance;
        vm.prank(alice);
        (uint256 eth, uint256 got) = game.claim(_ids(1));
        assertEq(eth, 0.027 ether);
        assertEq(alice.balance - before, 0.027 ether);
        assertEq(offm.balanceOf(alice), got);
        // all of the winners' share plus any Mother Lode, unless a Lucky Strike (alice is the only miner either way)
        assertGe(got, 35 ether);
    }

    function test_retargetsWhenHashWindowPasses() public {
        _deploy(alice, 1, 0.001 ether);
        _close();
        (OffMiner.Round memory r,,) = game.getRound(1);
        uint256 firstTarget = r.targetBlock;
        vm.roll(block.number + 300);
        game.crank();
        (r,,) = game.getRound(1);
        assertFalse(r.settled);
        assertEq(r.targetBlock, block.number + 1);
        assertGt(r.targetBlock, firstTarget);
        vm.roll(block.number + 2);
        game.crank();
        (r,,) = game.getRound(1);
        assertTrue(r.settled);
    }

    function test_proRataSplitAndFees() public {
        _deploy(alice, 1 << 7, 1 ether); // tile 7
        _deploy(bob, 1 << 7, 3 ether); // tile 7
        _deploy(carol, 1 << 9, 6 ether); // tile 9 (loses)
        _close();
        game.forceSettle(1, _seedFor(7, false, false));

        (OffMiner.Round memory r,,) = game.getRound(1);
        assertEq(r.winningTile, 7);
        assertEq(r.pot, 9 ether); // 10 ETH less 10%
        assertEq(game.treasuryEth(), 1 ether); // no stakers: the Vault's half goes to the treasury too

        vm.prank(alice);
        (uint256 a,) = game.claim(_ids(1));
        vm.prank(bob);
        (uint256 b,) = game.claim(_ids(1));
        vm.prank(carol);
        (uint256 c, uint256 co) = game.claim(_ids(1));
        assertEq(a, 2.25 ether);
        assertEq(b, 6.75 ether);
        assertEq(c, 0);
        assertEq(co, 0);
        assertEq(offm.balanceOf(alice), 35 ether / 4);
        assertEq(offm.balanceOf(bob), 35 ether * 3 / 4);
        assertEq(game.motherlodePool(), 10 ether + 5 ether); // 20% + the Vault's 10% (no stakers)

        // claiming twice pays nothing
        vm.prank(alice);
        (a,) = game.claim(_ids(1));
        assertEq(a, 0);

        game.withdrawTreasury();
        assertEq(treasury.balance, 1 ether);
    }

    function test_emptyWinningTileRollsOver() public {
        _deploy(alice, 1, 1 ether);
        _close();
        game.forceSettle(1, _seedFor(5, false, false));
        assertEq(game.rolloverPot(), 0.9 ether);
        assertEq(game.motherlodePool(), 50 ether); // nobody won: the whole emission goes to the Mother Lode

        _deploy(bob, 1 << 3, 1 ether);
        _close();
        game.forceSettle(2, _seedFor(3, false, false));
        (OffMiner.Round memory r,,) = game.getRound(2);
        assertEq(r.pot, 0.9 ether + 0.9 ether);
        assertEq(game.rolloverPot(), 0);
        vm.prank(bob);
        (uint256 eth,) = game.claim(_ids(2));
        assertEq(eth, 1.8 ether);
    }

    function test_luckyStrikePaysOneWeightedMiner() public {
        _deploy(alice, 1 << 4, 1 ether);
        _deploy(bob, 1 << 4, 1 ether);
        _deploy(alice, 1 << 4, 1 ether);
        _close();
        game.forceSettle(1, _seedFor(4, true, false));
        (OffMiner.Round memory r,,) = game.getRound(1);
        assertTrue(r.luckyStrike);
        assertTrue(r.luckyWinner == alice || r.luckyWinner == bob);
        address loser = r.luckyWinner == alice ? bob : alice;

        vm.prank(r.luckyWinner);
        (, uint256 w) = game.claim(_ids(1));
        vm.prank(loser);
        (, uint256 l) = game.claim(_ids(1));
        assertEq(w, 35 ether);
        assertEq(l, 0);
    }

    function test_luckyPickIsWeighted() public {
        // alice holds [0,1), bob [1,4), alice again [4,5) on tile 0
        _deploy(alice, 1, 1 ether);
        _deploy(bob, 1, 3 ether);
        _deploy(alice, 1, 1 ether);
        _close();
        uint256 aliceWins;
        uint256 trials = 60;
        for (uint256 i; i < trials; ++i) {
            // a fresh id each time would be costly; instead check _pick through repeated forced settles
            bytes32 s = _seedFor(0, true, false);
            s = keccak256(abi.encode(s, i));
            // re-derive with tile 0 and lucky on
            while (uint256(s) % 30 != 0 || uint256(keccak256(abi.encode(s, uint256(2)))) % 4 != 0) {
                s = keccak256(abi.encode(s));
            }
            uint256 point = uint256(keccak256(abi.encode(s, uint256(3)))) % 5 ether;
            address expected = point < 1 ether || point >= 4 ether ? alice : bob;
            if (expected == alice) aliceWins++;
            if (i == 0) {
                game.forceSettle(1, s);
                (OffMiner.Round memory r,,) = game.getRound(1);
                assertEq(r.luckyWinner, expected);
            }
        }
        assertGt(aliceWins, 0);
        assertLt(aliceWins, trials);
    }

    function test_motherlodePaysThePool() public {
        // round 1: nobody wins, the pool fills to 50
        _deploy(alice, 1, 1 ether);
        _close();
        game.forceSettle(1, _seedFor(29, false, false));
        assertEq(game.motherlodePool(), 50 ether);

        _deploy(alice, 1 << 2, 1 ether);
        _deploy(bob, 1 << 2, 1 ether);
        _close();
        game.forceSettle(2, _seedFor(2, false, true));
        (OffMiner.Round memory r,,) = game.getRound(2);
        assertTrue(r.motherlode);
        assertEq(r.motherlodeReward, 50 ether + 15 ether);
        assertEq(game.motherlodePool(), 0);
        vm.prank(alice);
        (, uint256 a) = game.claim(_ids(2));
        assertEq(a, 35 ether / 2 + 65 ether / 2);
    }

    function test_vaultEarnsFeesAndEmission() public {
        // bootstrap some OFFM for alice
        _deploy(alice, 1, 1 ether);
        _close();
        game.forceSettle(1, _seedFor(0, false, false));
        vm.prank(alice);
        game.claim(_ids(1));
        uint256 bal = offm.balanceOf(alice);
        assertEq(bal, 35 ether);

        vm.startPrank(alice);
        offm.approve(address(game), bal);
        game.stake(bal);
        vm.stopPrank();
        assertEq(game.totalStaked(), bal);

        _deploy(bob, 1 << 1, 10 ether);
        _close();
        game.forceSettle(2, _seedFor(1, false, false));
        // fee 1 ETH: 0.5 to the Vault, 0.5 to treasury; emission 50: 5 to the Vault
        (uint256 pe, uint256 po) = game.vaultPending(alice);
        assertApproxEqAbs(pe, 0.5 ether, 1e6);
        assertApproxEqAbs(po, 5 ether, 1e6);

        uint256 before = alice.balance;
        vm.prank(alice);
        game.claimVault();
        assertApproxEqAbs(alice.balance - before, 0.5 ether, 1e6);

        vm.prank(alice);
        game.unstake(bal);
        assertApproxEqAbs(offm.balanceOf(alice), bal + 5 ether, 1e6);
        assertEq(game.totalStaked(), 0);
    }

    function test_stockVeinDropsAndWithdraws() public {
        MockStockToken tsla = new MockStockToken("Tesla", "TSLA");
        tsla.mint(address(game), 1 ether);
        game.setVein(6, address(tsla), 0.4 ether);

        _deploy(alice, 1 << 6, 1 ether);
        _deploy(bob, 1 << 6, 3 ether);
        _close();
        game.forceSettle(1, _seedFor(6, false, false));
        (OffMiner.Round memory r,,) = game.getRound(1);
        assertEq(r.stockToken, address(tsla));
        assertEq(r.stockDrop, 0.4 ether);
        assertEq(game.stockReserved(address(tsla)), 0.4 ether);

        vm.prank(alice);
        game.claim(_ids(1));
        assertEq(game.stockOwed(alice, address(tsla)), 0.1 ether);
        vm.prank(alice);
        game.withdrawStock(address(tsla));
        assertEq(tsla.balanceOf(alice), 0.1 ether);

        // the owner can only take back what is not owed
        vm.expectRevert(OffMiner.BadAmount.selector);
        game.rescueToken(address(tsla), address(this), 0.7 ether);
        game.rescueToken(address(tsla), address(this), 0.6 ether);

        // reserve empty: the next win on tile 6 drops nothing
        _deploy(alice, 1 << 6, 1 ether);
        _close();
        game.forceSettle(2, _seedFor(6, false, false));
        (r,,) = game.getRound(2);
        assertEq(r.stockDrop, 0);
    }

    function test_halving() public {
        game.setMinedRounds(210_000);
        assertEq(game.emission(), 25 ether);
        game.setMinedRounds(420_000);
        assertEq(game.emission(), 12.5 ether);
        game.setMinedRounds(210_000 * 64);
        assertEq(game.emission(), 0);
    }

    function test_emptyRoundsAdvanceWithoutSettling() public {
        vm.warp(block.timestamp + 10 * DUR);
        game.crank();
        assertEq(game.currentRoundId(), 2);
        assertEq(game.settleCursor(), 2);
        _deploy(alice, 1, 0.01 ether);
        assertEq(game.getStakes(2, alice)[0], 0.01 ether);
    }

    function test_deployIntoExpiredRoundGoesToNext() public {
        _deploy(alice, 1, 0.01 ether);
        vm.warp(block.timestamp + DUR);
        _deploy(bob, 1, 0.01 ether);
        assertEq(game.currentRoundId(), 2);
        assertEq(game.getStakes(2, bob)[0], 0.01 ether);
        assertEq(game.getStakes(1, bob)[0], 0);
    }

    function test_claimRevertsOnOpenRound() public {
        _deploy(alice, 1, 0.01 ether);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(OffMiner.NotSettled.selector, 1));
        game.claim(_ids(1));
    }

    function test_pauseBlocksDeployOnly() public {
        _deploy(alice, 1, 1 ether);
        game.setParams(1_000, 5_000, 0.0001 ether, true);
        vm.prank(bob);
        vm.expectRevert(OffMiner.Paused.selector);
        game.deploy{value: 0.01 ether}(1, 0.01 ether);
        _close();
        game.forceSettle(1, _seedFor(0, false, false));
        vm.prank(alice);
        (uint256 eth,) = game.claim(_ids(1));
        assertEq(eth, 0.9 ether);
    }

    function test_onlyOwnerAdmin() public {
        vm.startPrank(alice);
        vm.expectRevert(OffMiner.NotOwner.selector);
        game.setParams(1_000, 5_000, 0.0001 ether, true);
        vm.expectRevert(OffMiner.NotOwner.selector);
        game.setVein(0, address(1), 1);
        vm.expectRevert(OffMiner.NotOwner.selector);
        game.setTreasury(alice);
        vm.stopPrank();
        vm.expectRevert(OffMiner.BadParam.selector);
        game.setParams(2_000, 5_000, 0.0001 ether, false);
        vm.expectRevert(OffMiner.BadParam.selector);
        game.setVein(0, address(offm), 1);
    }

    function test_ownershipIsTwoStep() public {
        game.transferOwnership(alice);
        assertEq(game.owner(), address(this));
        vm.prank(alice);
        game.acceptOwnership();
        assertEq(game.owner(), alice);
    }

    function test_onlyMinerMints() public {
        vm.expectRevert(OffMinerToken.NotMinter.selector);
        offm.mint(alice, 1);
    }

    /// Many random rounds through the real crank: the contract always holds what it owes.
    function testFuzz_solvency(uint256 salt) public {
        address[3] memory who = [alice, bob, carol];
        uint256 rounds = 6;
        for (uint256 i; i < rounds; ++i) {
            for (uint256 j; j < 3; ++j) {
                uint256 mask = uint256(keccak256(abi.encode(salt, i, j))) & ((1 << 30) - 1);
                if (mask == 0) mask = 1;
                uint256 amt = 0.0001 ether + (uint256(keccak256(abi.encode(salt, i, j, "a"))) % 0.01 ether);
                _deploy(who[j], mask, amt);
            }
            _close();
            vm.roll(block.number + 2);
            game.crank();
        }
        vm.roll(block.number + 2);
        game.crank();

        uint256 settledUpTo = game.settleCursor();
        uint256[] memory ids = new uint256[](settledUpTo - 1);
        for (uint256 i; i < ids.length; ++i) ids[i] = i + 1;
        for (uint256 j; j < 3; ++j) {
            vm.prank(who[j]);
            game.claim(ids);
        }

        // what is left must cover the treasury, the rollover pot and any open round
        (OffMiner.Round memory open,,) = game.getRound(game.currentRoundId());
        uint256 owed = game.treasuryEth() + game.rolloverPot() + open.totalDeployed;
        for (uint256 id = settledUpTo; id < game.currentRoundId(); ++id) {
            (OffMiner.Round memory r,,) = game.getRound(id);
            owed += r.totalDeployed;
        }
        assertGe(address(game).balance, owed);
        // and OFFM held covers the Mother Lode
        assertGe(offm.balanceOf(address(game)), game.motherlodePool());
    }
}
