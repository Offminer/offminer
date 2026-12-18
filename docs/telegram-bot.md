# OffMiner Telegram bot

A Telegram bot that reads the board and answers with signing links. It runs as a Vercel function at
`https://offminer.com/api/telegram` (`api/telegram.js`).

## What it does

| Command | Reply |
|---|---|
| `/round` | the open round, its ETH and miners, the busiest tiles, the minimum a tile and the last strike |
| `/odds` | the contract's draw and split: 1 tile in 30, the fee, the OFFM split, Lucky Strike and Mother Lode odds |
| `/mine AAPL HOOD 0.0001` | `AAPL + HOOD · 0.0002 ETH · Sign it in your wallet: offminer.com/mine?tiles=AAPL,HOOD&eth=0.0001` |
| `/mine 3 random 0.0001`, `/mine least 5 0.0001` | the same, with the tiles picked at random or from the least-crowded tiles of the open round |
| `/claim 0xWallet` | the rounds that wallet can claim, the ETH and OFFM in them, and a link to the claim panel on /mine |
| `/help` | the commands |

The link opens offminer.com/mine with the tiles selected and the amount a tile filled in. Nothing happens until the
user connects their own wallet there, presses Deploy and confirms in the wallet. The /mine page shows the live
round at that moment, so the reply leaves the current round out. An amount below the contract's minimum, an
unknown ticker or a paused contract gets a one-line reason instead of a link.

In a private chat, plain text that starts with `mine` works without the slash, and anything else gets the help. In
groups the bot only answers commands, and with `TELEGRAM_BOT_USERNAME` set, only commands addressed to it
(`/round@YourBot`). It never answers other bots.

## What it holds

- **No keys.** It never signs or sends a transaction. Its chain access goes through `lib/agentic`'s read guard,
  which allows only `eth_call`, `eth_chainId`, `eth_blockNumber` and `eth_getBalance`.
- **No storage.** Each update is answered from the chain and forgotten: no chat ids, no wallets, no logs of who
  asked what. For that reason there is no `/watch` (an alert when a round settles or a wallet can claim): it would
  have to keep chat ids and wallets and run on a schedule. That can be added later with a store, as a separate
  decision.
- **Only Telegram can call it.** Every request must carry the `X-Telegram-Bot-Api-Secret-Token` header with the
  secret given to `setWebhook`. Anything else gets 401 before the body is read. The comparison is constant-time.
- The bot token is used only to call `sendMessage`. If that call fails, the function still answers Telegram 200,
  so Telegram does not resend the same update over and over. (Telegram repeats a webhook request whose response is
  not 2xx.)

## Setup (the owner does this)

1. **Create the bot.** In Telegram, open @BotFather, send `/newbot`, and pick a name and a username. BotFather
   answers with the bot token. Optionally send `/setcommands`, choose the bot and paste:
   ```
   round - The open round and the last strike
   odds - How a round is drawn and paid
   mine - Signing link: /mine NVDA TSLA 0.0001
   claim - Rounds a wallet can claim: /claim 0xWallet
   help - The commands
   ```
2. **Pick a webhook secret**: 1 to 256 characters of `A-Z a-z 0-9 _ -` (Telegram's rule), for example
   `openssl rand -hex 32`. Save it in `~/.config/offminer/telegram.env` as `TELEGRAM_WEBHOOK_SECRET=...` and
   `chmod 600` the file.
3. **Vercel environment variables** (Project, Settings, Environment Variables, Production):
   - `TELEGRAM_BOT_TOKEN`: the token from step 1;
   - `TELEGRAM_WEBHOOK_SECRET`: the same secret as in step 2;
   - optional `TELEGRAM_BOT_USERNAME`: the bot's username without `@`, so group commands for other bots are
     ignored.

   Vercel applies environment variables to new deployments, so they take effect with the next deployment. Without both variables the function answers 503 and does nothing.
4. **Deploy**, so that `https://offminer.com/api/telegram` exists. Before setting the webhook, a quick
   check that it is live: `curl -s -X POST https://offminer.com/api/telegram` should answer `unauthorized`.
5. **Point the bot at the webhook**, once, from a clone of the repository:
   ```sh
   node bots/telegram-setwebhook.mjs
   ```
   It asks for the bot token in your terminal (what you type is not shown), reads `TELEGRAM_WEBHOOK_SECRET` from
   `~/.config/offminer/telegram.env` (or `--env <file>`), calls `setWebhook` with
   `url=https://offminer.com/api/telegram`, that `secret_token` and `allowed_updates=["message"]`, then calls
   `getWebhookInfo` and prints what Telegram reports. It never prints the token or the secret.
   `node bots/telegram-setwebhook.mjs --info` only prints `getWebhookInfo`, for checking later.

   The secret in the local file must be the same as the one in Vercel. If they differ, Telegram's requests get 401
   and `--info` shows it as the last error (`Wrong response from the webhook: 401 Unauthorized`).
6. **Try it**: send `/round` to the bot.

Steps 1 to 3 are done: the bot exists, both variables are set in Vercel Production, and
`~/.config/offminer/telegram.env` holds the secret (mode 600, one `TELEGRAM_WEBHOOK_SECRET` line in Telegram's
format). `/setcommands` is optional. Step 4 is the deployment that carries this file, and step 5 is the one step left after it.

## Network

By default the bot reads Robinhood Chain (chain id 4663) through the public RPC and links to `https://offminer.com`.
`OFFMINER_RPC`, `OFFMINER_MINER`, `OFFMINER_SITE` and `OFFMINER_NET` (see `lib/agentic/net.js`) override that.

## Tests

```sh
node --test lib/agentic/test/telegram.test.js     # the webhook with fake updates and a stubbed sendMessage
node --test bots/test/telegram-setwebhook.test.mjs # setWebhook and getWebhookInfo with a stubbed Telegram
```

Neither calls Telegram. The webhook tests send Telegram-shaped update JSON to the handler in-process, with a fake
chain, and check the secret header, every command, the HTML escaping, groups, other bots, chain failures, failed
sends and non-message updates. The setWebhook tests check the request bodies, that the token and the secret never
appear in the output (Telegram errors included), the hidden prompt, and that nothing is called without a usable
token and secret.

The handler was also run in-process against Robinhood Chain (reads through `https://offminer.com/rpc`, sendMessage
stubbed) on 2026-12-18. The reply to `/mine AAPL HOOD 0.0001` was, as HTML:

```
AAPL + HOOD · 0.0002 ETH · Sign it in your wallet: <a href="https://offminer.com/mine?tiles=AAPL,HOOD&amp;eth=0.0001">offminer.com/mine?tiles=AAPL,HOOD&amp;eth=0.0001</a>
```

which Telegram shows as `AAPL + HOOD · 0.0002 ETH · Sign it in your wallet: offminer.com/mine?tiles=AAPL,HOOD&eth=0.0001`,
with the link going to `https://offminer.com/mine?tiles=AAPL,HOOD&eth=0.0001`.

Not tested: a real Telegram delivery, and the function running on Vercel. Both happen after the deployment.
