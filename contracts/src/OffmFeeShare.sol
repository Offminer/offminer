// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Min {
    function balanceOf(address) external view returns (uint256);
}

interface IOffMinerTreasury {
    function withdrawTreasury() external;
}

/// @title OffmFeeShare
/// @notice Stake $OFFM, earn ETH from OffMiner's rounds.
///
/// Set as OffMiner's `treasury`, this contract receives the treasury's share of the protocol fee on every round's ETH
/// each time anyone calls `OffMiner.withdrawTreasury()` (or `pull()` here). Every deposit is streamed to stakers over
/// the next 7 days, pro-rata to stake, so staking just before a deposit earns only for the time staked.
///
/// There is no owner and no admin function: nothing can change the token, the stream length or who gets paid, and
/// nobody can take the staked $OFFM or the ETH. Unstake and claim at any time; there is no lock-up and no fee.
/// ETH that streams while nothing is staked is queued and streamed again from the next stake.
/// $OFFM sent here without `stake` is not counted and cannot be recovered.
contract OffmFeeShare {
    uint256 public constant DURATION = 7 days;
    uint256 private constant ACC = 1e30;

    address public immutable token; // $OFFM
    IOffMinerTreasury public immutable miner;

    uint256 public totalStaked;
    uint256 public rate; // wei per second, scaled by ACC
    uint256 public periodFinish;
    uint256 public lastUpdate;
    uint256 public accPerShare; // wei per staked unit, scaled by ACC
    uint256 public queued; // wei that streamed while nothing was staked
    uint256 public totalReceived;
    uint256 public totalPaid;

    mapping(address => uint256) public staked;
    mapping(address => uint256) public paidPerShare;
    mapping(address => uint256) public owed;

    uint256 private locked = 1;

    event Funded(address indexed from, uint256 amount, uint256 rate, uint256 periodFinish);
    event Staked(address indexed staker, uint256 amount);
    event Unstaked(address indexed staker, uint256 amount);
    event Claimed(address indexed staker, uint256 amount);

    error BadAmount();
    error NothingToClaim();
    error Reentrancy();
    error TokenTransferFailed();
    error EthTransferFailed();

    modifier nonReentrant() {
        if (locked != 1) revert Reentrancy();
        locked = 2;
        _;
        locked = 1;
    }

    constructor(address token_, address miner_) {
        token = token_;
        miner = IOffMinerTreasury(miner_);
    }

    /// ETH from OffMiner's treasury, or from anyone, is streamed to stakers over the next 7 days.
    receive() external payable {
        totalReceived += msg.value;
        _notify(msg.value, msg.sender);
    }

    /// Asks OffMiner to send its accrued treasury ETH here. Anyone may call it; it reverts if nothing has accrued.
    function pull() external {
        miner.withdrawTreasury();
    }

    function stake(uint256 amount) external nonReentrant {
        if (amount == 0) revert BadAmount();
        _update();
        _settle(msg.sender);
        uint256 before = IERC20Min(token).balanceOf(address(this));
        _call(abi.encodeWithSelector(0x23b872dd, msg.sender, address(this), amount)); // transferFrom
        uint256 got = IERC20Min(token).balanceOf(address(this)) - before;
        if (got == 0) revert BadAmount();
        bool wasEmpty = totalStaked == 0;
        staked[msg.sender] += got;
        totalStaked += got;
        if (wasEmpty && queued != 0) {
            uint256 q = queued;
            queued = 0;
            _notify(q, address(this));
        }
        emit Staked(msg.sender, got);
    }

    function unstake(uint256 amount) external nonReentrant {
        if (amount == 0 || amount > staked[msg.sender]) revert BadAmount();
        _update();
        _settle(msg.sender);
        staked[msg.sender] -= amount;
        totalStaked -= amount;
        _call(abi.encodeWithSelector(0xa9059cbb, msg.sender, amount)); // transfer
        emit Unstaked(msg.sender, amount);
    }

    function claim() external nonReentrant returns (uint256 amount) {
        _update();
        _settle(msg.sender);
        amount = owed[msg.sender];
        if (amount == 0) revert NothingToClaim();
        owed[msg.sender] = 0;
        totalPaid += amount;
        (bool ok,) = msg.sender.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
        emit Claimed(msg.sender, amount);
    }

    /// ETH a staker can claim right now.
    function earned(address who) external view returns (uint256) {
        uint256 acc = accPerShare;
        uint256 t = block.timestamp < periodFinish ? block.timestamp : periodFinish;
        if (t > lastUpdate && totalStaked != 0) acc += rate * (t - lastUpdate) / totalStaked;
        return owed[who] + staked[who] * (acc - paidPerShare[who]) / ACC;
    }

    /// ETH per second being streamed to all stakers right now (unscaled, rounded down).
    function ethPerSecond() external view returns (uint256) {
        return block.timestamp < periodFinish ? rate / ACC : 0;
    }

    // ------------------------------------------------------------------ internals

    function _update() internal {
        uint256 t = block.timestamp < periodFinish ? block.timestamp : periodFinish;
        if (t <= lastUpdate) return;
        uint256 emitted = rate * (t - lastUpdate);
        if (totalStaked == 0) queued += emitted / ACC;
        else accPerShare += emitted / totalStaked;
        lastUpdate = t;
    }

    function _settle(address who) internal {
        uint256 s = staked[who];
        if (s != 0) owed[who] += s * (accPerShare - paidPerShare[who]) / ACC;
        paidPerShare[who] = accPerShare;
    }

    function _notify(uint256 amount, address from) internal {
        _update();
        uint256 add = amount * ACC;
        if (block.timestamp < periodFinish) add += rate * (periodFinish - block.timestamp);
        rate = add / DURATION;
        lastUpdate = block.timestamp;
        periodFinish = block.timestamp + DURATION;
        emit Funded(from, amount, rate, periodFinish);
    }

    function _call(bytes memory data) internal {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenTransferFailed();
    }
}
