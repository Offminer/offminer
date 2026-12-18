# Security

OffMiner's contracts hold player ETH, so we take reports seriously.

## Scope

- `contracts/src/OffMiner.sol` and `contracts/src/OffMinerToken.sol` as deployed on Robinhood Chain (chain id 4663):
  OffMiner `0xdF91689AEd5F4C0FD633a358DfB63bc180Bb78aB`, OFFM `0x3735D8868ACD60CA0c01aD7eB8bfC7393ce0c2aA`.
- `keeper/keeper.js`, where a bug could stall rounds or waste the keeper's gas.

The mocks in `contracts/src/mocks/` are test helpers and are never deployed to mainnet.

## Reporting

Please report privately, not in a public issue:

- GitHub: the **Security** tab of this repository, **Report a vulnerability**.
- X: a direct message to [@offminerdotcom](https://x.com/offminerdotcom), asking for a private channel.

Include the affected function, a description of the impact and, if you can, a Foundry test that reproduces it. We will
acknowledge a report within 72 hours and keep you informed until it is resolved.

## Known properties

- The winning tile comes from the hash of an L2 block that does not exist when the round closes (see the README). A
  Robinhood Chain sequencer could in principle influence that hash; players accept the chain's trust model.
- The owner's powers are listed in the README under "What the owner can and cannot do". The fee is capped at 15% in
  code and the owner cannot mint OFFM or move round pots.
- The contracts have not been audited by a third party.
