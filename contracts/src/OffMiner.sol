// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {OffMinerToken} from "./OffMinerToken.sol";

/// Arbitrum's system precompile. Robinhood Chain is an Arbitrum Orbit chain, so it lives at 0x64.
/// On Arbitrum, block.number is the parent chain's block and blockhash() is not usable for
/// randomness, so OffMiner reads the chain's own L2 block number and hash from here instead.
interface IArbSys {
    function arbBlockNumber() external view returns (uint256);
    function arbBlockHash(uint256 arbBlockNum) external view returns (bytes32);
}

interface IERC20Balance {
    function balanceOf(address) external view returns (uint256);
}

/// @title OffMiner
/// @notice A mining game for US stocks on Robinhood Chain.
///
/// The board has 30 tiles, one per US stock. Each round lasts `roundDuration` seconds. Miners
/// deploy ETH on any tiles they like. When the round closes, the hash of the next L2 block decides
/// one winning tile. Everyone on that tile splits the round's ETH pro-rata (after the protocol fee)
/// and mines that round's fresh OFFM.
///
/// - OFFM emission starts at 50 per mined round and halves every 210,000 mined rounds (cap 21M).
///   70% goes to the winning tile, 20% to the Mother Lode, 10% to the Vault.
/// - Lucky Strike (1 in 4 rounds): the winning tile's whole OFFM share goes to one miner on it,
///   picked at random, weighted by stake.
/// - Mother Lode (1 in 625 rounds): the jackpot pool pays out to the winning tile, pro-rata.
/// - Stock Veins: a tile can be funded with a real stock token. While it holds a reserve, each
///   round that tile wins drops a fixed amount of it to the tile's miners, pro-rata.
/// - Vault: stake OFFM to earn a share of the ETH fee and 10% of emission.
///
/// Rounds advance themselves: every deploy, claim or `crank()` closes an expired round, opens the
/// next one and settles closed rounds whose target block has passed. Anyone may call `crank()`.
contract OffMiner {
    // ------------------------------------------------------------------ constants

    uint256 public constant TILES = 30;
    uint256 internal constant ALL_TILES = (1 << 30) - 1;
    uint256 public constant BPS = 10_000;

    uint256 public constant INITIAL_REWARD = 50 ether;
    uint256 public constant HALVING_INTERVAL = 210_000;
    uint256 public constant WINNERS_BPS = 7_000;
    uint256 public constant MOTHERLODE_BPS = 2_000; // the remaining 10% goes to the Vault

    uint256 public constant LUCKY_ODDS = 4;
    uint256 public constant MOTHERLODE_ODDS = 625;

    uint256 public constant MAX_FEE_BPS = 1_500;
    uint256 public constant MAX_MIN_DEPLOY = 1 ether;

    /// ArbSys serves the last 256 block hashes; retarget a little before that.
    uint256 internal constant HASH_WINDOW = 250;
    uint256 internal constant MAX_SETTLES_PER_CRANK = 4;
    uint256 internal constant ACC = 1e18;

    IArbSys internal constant ARBSYS = IArbSys(address(100));

    // ------------------------------------------------------------------ types

    struct Round {
        uint64 start;
        uint64 end;
        uint64 targetBlock; // L2 block whose hash decides the round; set when the round closes
        uint32 miners; // distinct wallets that deployed
        uint8 winningTile;
        bool settled;
        bool luckyStrike;
        bool motherlode;
        address luckyWinner;
        address stockToken;
        uint256 totalDeployed;
        uint256 winningDeployed;
        uint256 pot; // ETH paid to the winning tile, pro-rata
        uint256 reward; // OFFM paid to the winning tile (pro-rata, or all to luckyWinner)
        uint256 motherlodeReward; // OFFM jackpot paid to the winning tile, pro-rata
        uint256 stockDrop; // stock token paid to the winning tile, pro-rata
        bytes32 entropy; // running hash of every deploy in the round
        bytes32 seed;
    }

    struct Entry {
        address miner;
        uint96 cumulative; // running total on the tile after this entry
    }

    struct Vein {
        address token;
        uint96 dropPerRound;
    }

    struct Staker {
        uint256 amount;
        uint256 ethDebt;
        uint256 offmDebt;
        uint256 ethOwed;
        uint256 offmOwed;
    }

    struct State {
        uint256 currentRoundId;
        uint256 settleCursor;
        uint256 minedRounds;
        uint256 emission;
        uint256 rolloverPot;
        uint256 motherlodePool;
        uint256 treasuryEth;
        uint256 totalStaked;
        uint256 totalEthDeployed;
        uint256 totalOffmMined;
        uint256 offmSupply;
        uint256 minDeploy;
        uint256 roundDuration;
        uint256 feeBps;
        uint256 vaultFeeShareBps;
        uint256 l2BlockNumber;
        uint256 timestamp;
        bool paused;
    }

    // ------------------------------------------------------------------ storage

    OffMinerToken public immutable offm;
    uint64 public immutable roundDuration;

    address public owner;
    address public pendingOwner;
    address public treasury;
    uint16 public feeBps = 1_000; // 10% of each round's ETH
    uint16 public vaultFeeShareBps = 5_000; // half of that fee goes to the Vault
    uint128 public minDeploy = 0.0001 ether; // per tile
    bool public paused;

    uint256 public currentRoundId;
    uint256 public settleCursor; // every round below this id is settled
    uint256 public minedRounds; // settled rounds that had deploys; drives the halving
    uint256 public rolloverPot; // ETH from rounds whose winning tile was empty
    uint256 public motherlodePool; // OFFM
    uint256 public treasuryEth;
    uint256 public totalEthDeployed;
    uint256 public totalOffmMined;

    uint256 public totalStaked;
    uint256 public accEthPerShare;
    uint256 public accOffmPerShare;

    mapping(uint256 => Round) internal _rounds;
    mapping(uint256 => uint256[30]) internal _tileTotals;
    mapping(uint256 => uint32[30]) internal _tileMiners;
    mapping(uint256 => mapping(address => uint256[30])) internal _stakes;
    mapping(uint256 => mapping(uint256 => Entry[])) internal _entries;
    mapping(uint256 => mapping(address => bool)) public joined;
    mapping(uint256 => mapping(address => bool)) public claimed;
    mapping(address => uint256[]) internal _userRounds;

    mapping(uint256 => Vein) public veins;
    mapping(address => uint256) public stockReserved;
    mapping(address => mapping(address => uint256)) public stockOwed;

    mapping(address => Staker) public stakers;

    uint256 private _lock = 1;

    // ------------------------------------------------------------------ events

    event RoundOpened(uint256 indexed id, uint64 start, uint64 end);
    event RoundClosed(uint256 indexed id, uint256 targetBlock);
    event Retargeted(uint256 indexed id, uint256 targetBlock);
    event Deployed(uint256 indexed id, address indexed miner, uint256 tileMask, uint256 amountPerTile, uint256 total);
    event RoundSettled(
        uint256 indexed id,
        uint8 winningTile,
        uint256 totalDeployed,
        uint256 winningDeployed,
        uint256 pot,
        uint256 reward,
        bool luckyStrike,
        address luckyWinner,
        bool motherlode,
        uint256 motherlodeReward
    );
    event VeinDrop(uint256 indexed id, address indexed token, uint256 amount);
    event Claimed(address indexed miner, uint256 eth, uint256 offm);
    event StockWithdrawn(address indexed miner, address indexed token, uint256 amount);
    event Staked(address indexed staker, uint256 amount);
    event Unstaked(address indexed staker, uint256 amount);
    event VaultClaimed(address indexed staker, uint256 eth, uint256 offm);
    event PotFunded(address indexed from, uint256 amount);
    event TreasuryWithdrawn(address indexed to, uint256 amount);
    event VeinSet(uint256 indexed tile, address indexed token, uint256 dropPerRound);
    event ParamsSet(uint256 feeBps, uint256 vaultFeeShareBps, uint256 minDeploy, bool paused);
    event TreasurySet(address treasury);
    event OwnershipTransferStarted(address indexed from, address indexed to);
    event OwnershipTransferred(address indexed from, address indexed to);

    // ------------------------------------------------------------------ errors

    error Paused();
    error BadTiles();
    error BadAmount();
    error BadValue();
    error NotSettled(uint256 id);
    error NothingToClaim();
    error NotOwner();
    error BadParam();
    error EthTransferFailed();
    error TokenTransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address treasury_, uint64 roundDuration_) {
        if (treasury_ == address(0)) revert BadParam();
        if (roundDuration_ < 10 || roundDuration_ > 1 days) revert BadParam();
        owner = msg.sender;
        treasury = treasury_;
        roundDuration = roundDuration_;
        offm = new OffMinerToken();
        settleCursor = 1;
        _open(1);
        emit OwnershipTransferred(address(0), msg.sender);
    }

    // ------------------------------------------------------------------ mining

    /// Deploy `amountPerTile` wei on every tile set in `tileMask` (bit i = tile i).
    /// msg.value must equal amountPerTile times the number of tiles.
    function deploy(uint256 tileMask, uint256 amountPerTile) external payable nonReentrant {
        if (paused) revert Paused();
        if (tileMask == 0 || tileMask > ALL_TILES) revert BadTiles();
        if (amountPerTile < minDeploy || amountPerTile > type(uint88).max) revert BadAmount();
        if (msg.value != amountPerTile * _popcount(tileMask)) revert BadValue();

        _crank();

        uint256 id = currentRoundId;
        Round storage r = _rounds[id];
        if (!joined[id][msg.sender]) {
            joined[id][msg.sender] = true;
            _userRounds[msg.sender].push(id);
            unchecked {
                ++r.miners;
            }
        }

        uint256[30] storage stakes = _stakes[id][msg.sender];
        uint256[30] storage totals = _tileTotals[id];
        uint32[30] storage tileMiners = _tileMiners[id];
        for (uint256 t; t < TILES; ++t) {
            if (tileMask & (1 << t) == 0) continue;
            if (stakes[t] == 0) tileMiners[t] += 1;
            stakes[t] += amountPerTile;
            uint256 newTotal = totals[t] + amountPerTile;
            if (newTotal > type(uint96).max) revert BadAmount();
            totals[t] = newTotal;
            Entry[] storage list = _entries[id][t];
            uint256 len = list.length;
            if (len != 0 && list[len - 1].miner == msg.sender) {
                list[len - 1].cumulative = uint96(newTotal);
            } else {
                list.push(Entry(msg.sender, uint96(newTotal)));
            }
        }

        r.totalDeployed += msg.value;
        totalEthDeployed += msg.value;
        r.entropy = keccak256(abi.encode(r.entropy, msg.sender, tileMask, amountPerTile, block.timestamp));
        emit Deployed(id, msg.sender, tileMask, amountPerTile, msg.value);
    }

    /// Close an expired round, open the next, and settle closed rounds that are ready. Anyone may call.
    function crank() external nonReentrant {
        _crank();
    }

    /// Collect ETH, OFFM and stock credit from settled rounds. Rounds already claimed are skipped.
    function claim(uint256[] calldata ids) external nonReentrant returns (uint256 eth, uint256 offmOut) {
        _crank();
        for (uint256 i; i < ids.length; ++i) {
            uint256 id = ids[i];
            Round storage r = _rounds[id];
            if (!r.settled) revert NotSettled(id);
            if (claimed[id][msg.sender]) continue;
            claimed[id][msg.sender] = true;
            (uint256 e, uint256 o, uint256 s) = _share(r, id, msg.sender);
            eth += e;
            offmOut += o;
            if (s != 0) stockOwed[msg.sender][r.stockToken] += s;
        }
        if (offmOut != 0) offm.transfer(msg.sender, offmOut);
        if (eth != 0) _sendEth(msg.sender, eth);
        emit Claimed(msg.sender, eth, offmOut);
    }

    /// Withdraw stock tokens credited by `claim`.
    function withdrawStock(address token) external nonReentrant {
        uint256 amount = stockOwed[msg.sender][token];
        if (amount == 0) revert NothingToClaim();
        stockOwed[msg.sender][token] = 0;
        stockReserved[token] -= amount;
        _safeTransfer(token, msg.sender, amount);
        emit StockWithdrawn(msg.sender, token, amount);
    }

    /// Add ETH to the next winning tile's pot.
    function fundPot() external payable {
        if (msg.value == 0) revert BadValue();
        rolloverPot += msg.value;
        emit PotFunded(msg.sender, msg.value);
    }

    // ------------------------------------------------------------------ vault

    function stake(uint256 amount) external nonReentrant {
        if (amount == 0) revert BadAmount();
        Staker storage s = stakers[msg.sender];
        _accrue(s);
        if (!offm.transferFrom(msg.sender, address(this), amount)) revert TokenTransferFailed();
        s.amount += amount;
        totalStaked += amount;
        _resetDebt(s);
        emit Staked(msg.sender, amount);
    }

    function unstake(uint256 amount) external nonReentrant {
        Staker storage s = stakers[msg.sender];
        if (amount == 0 || amount > s.amount) revert BadAmount();
        _accrue(s);
        s.amount -= amount;
        totalStaked -= amount;
        _resetDebt(s);
        offm.transfer(msg.sender, amount);
        emit Unstaked(msg.sender, amount);
    }

    function claimVault() external nonReentrant returns (uint256 eth, uint256 offmOut) {
        Staker storage s = stakers[msg.sender];
        _accrue(s);
        _resetDebt(s);
        eth = s.ethOwed;
        offmOut = s.offmOwed;
        if (eth == 0 && offmOut == 0) revert NothingToClaim();
        s.ethOwed = 0;
        s.offmOwed = 0;
        if (offmOut != 0) offm.transfer(msg.sender, offmOut);
        if (eth != 0) _sendEth(msg.sender, eth);
        emit VaultClaimed(msg.sender, eth, offmOut);
    }

    // ------------------------------------------------------------------ treasury and admin

    /// Sends the treasury's accrued ETH (protocol fee, for buybacks and development) to `treasury`.
    function withdrawTreasury() external nonReentrant {
        uint256 amount = treasuryEth;
        if (amount == 0) revert NothingToClaim();
        treasuryEth = 0;
        _sendEth(treasury, amount);
        emit TreasuryWithdrawn(treasury, amount);
    }

    function setTreasury(address treasury_) external onlyOwner {
        if (treasury_ == address(0)) revert BadParam();
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    function setParams(uint16 feeBps_, uint16 vaultFeeShareBps_, uint128 minDeploy_, bool paused_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS || vaultFeeShareBps_ > BPS) revert BadParam();
        if (minDeploy_ == 0 || minDeploy_ > MAX_MIN_DEPLOY) revert BadParam();
        feeBps = feeBps_;
        vaultFeeShareBps = vaultFeeShareBps_;
        minDeploy = minDeploy_;
        paused = paused_;
        emit ParamsSet(feeBps_, vaultFeeShareBps_, minDeploy_, paused_);
    }

    /// Attach a stock token to a tile. Fund it by transferring the token to this contract.
    /// Pass token = address(0) to detach.
    function setVein(uint256 tile, address token, uint96 dropPerRound) external onlyOwner {
        if (tile >= TILES || token == address(offm)) revert BadParam();
        veins[tile] = Vein(token, dropPerRound);
        emit VeinSet(tile, token, dropPerRound);
    }

    /// Take back stock tokens that are not owed to any miner. Never OFFM.
    function rescueToken(address token, address to, uint256 amount) external onlyOwner {
        if (token == address(offm) || to == address(0)) revert BadParam();
        uint256 free = IERC20Balance(token).balanceOf(address(this)) - stockReserved[token];
        if (amount > free) revert BadAmount();
        _safeTransfer(token, to, amount);
    }

    function transferOwnership(address to) external onlyOwner {
        pendingOwner = to;
        emit OwnershipTransferStarted(owner, to);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    // ------------------------------------------------------------------ views

    function state() external view returns (State memory s) {
        s.currentRoundId = currentRoundId;
        s.settleCursor = settleCursor;
        s.minedRounds = minedRounds;
        s.emission = _emission();
        s.rolloverPot = rolloverPot;
        s.motherlodePool = motherlodePool;
        s.treasuryEth = treasuryEth;
        s.totalStaked = totalStaked;
        s.totalEthDeployed = totalEthDeployed;
        s.totalOffmMined = totalOffmMined;
        s.offmSupply = offm.totalSupply();
        s.minDeploy = minDeploy;
        s.roundDuration = roundDuration;
        s.feeBps = feeBps;
        s.vaultFeeShareBps = vaultFeeShareBps;
        s.l2BlockNumber = ARBSYS.arbBlockNumber();
        s.timestamp = block.timestamp;
        s.paused = paused;
    }

    function getRound(uint256 id)
        external
        view
        returns (Round memory round, uint256[30] memory tileTotals, uint32[30] memory tileMiners)
    {
        return (_rounds[id], _tileTotals[id], _tileMiners[id]);
    }

    function getStakes(uint256 id, address miner) external view returns (uint256[30] memory) {
        return _stakes[id][miner];
    }

    function userRoundCount(address miner) external view returns (uint256) {
        return _userRounds[miner].length;
    }

    /// The miner's rounds, newest first, skipping `offset` of the newest.
    function getUserRounds(address miner, uint256 offset, uint256 limit) external view returns (uint256[] memory ids) {
        uint256[] storage all = _userRounds[miner];
        uint256 n = all.length;
        if (offset >= n) return new uint256[](0);
        uint256 count = n - offset < limit ? n - offset : limit;
        ids = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            ids[i] = all[n - 1 - offset - i];
        }
    }

    /// What `claim(ids)` would pay right now. Unsettled and claimed rounds count as zero.
    function pending(address miner, uint256[] calldata ids)
        external
        view
        returns (uint256 eth, uint256 offmOut, uint256 claimable)
    {
        for (uint256 i; i < ids.length; ++i) {
            Round storage r = _rounds[ids[i]];
            if (!r.settled || claimed[ids[i]][miner]) continue;
            (uint256 e, uint256 o,) = _share(r, ids[i], miner);
            eth += e;
            offmOut += o;
            claimable++;
        }
    }

    function vaultPending(address staker) external view returns (uint256 eth, uint256 offmOut) {
        Staker storage s = stakers[staker];
        eth = s.ethOwed + s.amount * accEthPerShare / ACC - s.ethDebt;
        offmOut = s.offmOwed + s.amount * accOffmPerShare / ACC - s.offmDebt;
    }

    function emission() external view returns (uint256) {
        return _emission();
    }

    /// True when `crank()` would close a round or settle one. For keepers.
    function crankNeeded() external view returns (bool) {
        if (block.timestamp >= _rounds[currentRoundId].end) return true;
        uint256 cursor = settleCursor;
        if (cursor >= currentRoundId) return false;
        Round storage r = _rounds[cursor];
        return r.settled || ARBSYS.arbBlockNumber() > r.targetBlock;
    }

    // ------------------------------------------------------------------ internals

    function _open(uint256 id) internal {
        currentRoundId = id;
        Round storage r = _rounds[id];
        r.start = uint64(block.timestamp);
        r.end = uint64(block.timestamp + roundDuration);
        emit RoundOpened(id, r.start, r.end);
    }

    function _crank() internal {
        uint256 cur = currentRoundId;
        uint256 cursor = settleCursor;
        uint256 n;
        while (cursor < cur && n < MAX_SETTLES_PER_CRANK) {
            if (!_trySettle(cursor)) break;
            unchecked {
                ++cursor;
                ++n;
            }
        }

        Round storage r = _rounds[cur];
        if (block.timestamp >= r.end) {
            if (r.totalDeployed == 0) {
                r.settled = true; // nothing was deployed, nothing to mine
                if (cursor == cur) cursor = cur + 1;
            } else {
                uint64 target = uint64(ARBSYS.arbBlockNumber() + 1);
                r.targetBlock = target;
                emit RoundClosed(cur, target);
            }
            _open(cur + 1);
        }
        settleCursor = cursor;
    }

    function _trySettle(uint256 id) internal returns (bool) {
        Round storage r = _rounds[id];
        if (r.settled) return true;
        uint256 target = r.targetBlock;
        uint256 bn = ARBSYS.arbBlockNumber();
        if (bn <= target) return false;
        if (bn - target > HASH_WINDOW) {
            uint64 next = uint64(bn + 1);
            r.targetBlock = next;
            emit Retargeted(id, next);
            return false;
        }
        bytes32 seed = keccak256(abi.encode(ARBSYS.arbBlockHash(target), id, r.entropy));
        _settle(id, r, seed);
        return true;
    }

    function _settle(uint256 id, Round storage r, bytes32 seed) internal {
        uint256 win = uint256(seed) % TILES;
        uint256 winTotal = _tileTotals[id][win];
        uint256 net = _takeFee(r.totalDeployed);
        (uint256 toWinners, uint256 toLode) = _mint();

        r.winningTile = uint8(win);
        r.winningDeployed = winTotal;
        r.seed = seed;
        r.settled = true;

        if (winTotal == 0) {
            rolloverPot += net;
            motherlodePool += toLode + toWinners;
        } else {
            r.pot = net + rolloverPot;
            rolloverPot = 0;
            r.reward = toWinners;
            motherlodePool += toLode;
            if (uint256(keccak256(abi.encode(seed, uint256(1)))) % MOTHERLODE_ODDS == 0) {
                r.motherlode = true;
                r.motherlodeReward = motherlodePool;
                motherlodePool = 0;
            }
            if (uint256(keccak256(abi.encode(seed, uint256(2)))) % LUCKY_ODDS == 0) {
                r.luckyStrike = true;
                r.luckyWinner = _pick(id, win, uint256(keccak256(abi.encode(seed, uint256(3)))) % winTotal);
            }
            _dropVein(id, r, win);
        }

        _emitSettled(id, r);
    }

    function _emitSettled(uint256 id, Round storage r) internal {
        emit RoundSettled(
            id,
            r.winningTile,
            r.totalDeployed,
            r.winningDeployed,
            r.pot,
            r.reward,
            r.luckyStrike,
            r.luckyWinner,
            r.motherlode,
            r.motherlodeReward
        );
    }

    /// Takes the protocol fee from a round's ETH and returns what is left for the winners.
    function _takeFee(uint256 total) internal returns (uint256 net) {
        uint256 fee = total * feeBps / BPS;
        uint256 toVault = fee * vaultFeeShareBps / BPS;
        uint256 toTreasury = fee - toVault;
        if (toVault != 0) {
            if (totalStaked == 0) toTreasury += toVault;
            else accEthPerShare += toVault * ACC / totalStaked;
        }
        treasuryEth += toTreasury;
        net = total - fee;
    }

    /// Mints the round's OFFM and splits it. Returns the winners' share and the Mother Lode's share.
    function _mint() internal returns (uint256 toWinners, uint256 toLode) {
        uint256 reward = _emission();
        unchecked {
            ++minedRounds;
        }
        if (reward == 0) return (0, 0);
        offm.mint(address(this), reward);
        totalOffmMined += reward;
        toWinners = reward * WINNERS_BPS / BPS;
        toLode = reward * MOTHERLODE_BPS / BPS;
        uint256 toVault = reward - toWinners - toLode;
        if (totalStaked == 0) toLode += toVault;
        else accOffmPerShare += toVault * ACC / totalStaked;
    }

    function _emission() internal view returns (uint256) {
        uint256 epoch = minedRounds / HALVING_INTERVAL;
        if (epoch >= 64) return 0;
        uint256 reward = INITIAL_REWARD >> epoch;
        uint256 left = offm.MAX_SUPPLY() - totalOffmMined;
        return reward < left ? reward : left;
    }

    /// The miner whose stake on `tile` covers `point` (0 <= point < tile total).
    function _pick(uint256 id, uint256 tile, uint256 point) internal view returns (address) {
        Entry[] storage list = _entries[id][tile];
        uint256 lo;
        uint256 hi = list.length - 1;
        while (lo < hi) {
            uint256 mid = (lo + hi) >> 1;
            if (list[mid].cumulative > point) hi = mid;
            else lo = mid + 1;
        }
        return list[lo].miner;
    }

    function _dropVein(uint256 id, Round storage r, uint256 tile) internal {
        Vein memory v = veins[tile];
        if (v.token == address(0) || v.dropPerRound == 0) return;
        uint256 bal;
        try IERC20Balance(v.token).balanceOf(address(this)) returns (uint256 b) {
            bal = b;
        } catch {
            return;
        }
        uint256 reserved = stockReserved[v.token];
        if (bal <= reserved) return;
        uint256 drop = bal - reserved;
        if (drop > v.dropPerRound) drop = v.dropPerRound;
        stockReserved[v.token] = reserved + drop;
        r.stockToken = v.token;
        r.stockDrop = drop;
        emit VeinDrop(id, v.token, drop);
    }

    function _share(Round storage r, uint256 id, address miner)
        internal
        view
        returns (uint256 eth, uint256 offmOut, uint256 stock)
    {
        uint256 winTotal = r.winningDeployed;
        if (winTotal == 0) return (0, 0, 0);
        uint256 s = _stakes[id][miner][r.winningTile];
        if (s == 0) return (0, 0, 0);
        eth = r.pot * s / winTotal;
        if (r.luckyStrike) {
            if (r.luckyWinner == miner) offmOut = r.reward;
        } else {
            offmOut = r.reward * s / winTotal;
        }
        offmOut += r.motherlodeReward * s / winTotal;
        stock = r.stockDrop * s / winTotal;
    }

    function _accrue(Staker storage s) internal {
        if (s.amount == 0) return;
        s.ethOwed += s.amount * accEthPerShare / ACC - s.ethDebt;
        s.offmOwed += s.amount * accOffmPerShare / ACC - s.offmDebt;
    }

    function _resetDebt(Staker storage s) internal {
        s.ethDebt = s.amount * accEthPerShare / ACC;
        s.offmDebt = s.amount * accOffmPerShare / ACC;
    }

    function _sendEth(address to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }

    function _safeTransfer(address token, address to, uint256 amount) internal {
        if (token.code.length == 0) revert TokenTransferFailed();
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(0xa9059cbb, to, amount));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TokenTransferFailed();
    }

    function _popcount(uint256 x) internal pure returns (uint256 c) {
        while (x != 0) {
            x &= x - 1;
            unchecked {
                ++c;
            }
        }
    }
}
