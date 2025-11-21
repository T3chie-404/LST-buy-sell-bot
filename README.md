# Solana Token Trading Bot

A generic trading bot to maintain price freshness for any SPL token by executing alternating buy and sell trades on the **SOL/Token pair** using the Jupiter Aggregator.

Originally designed for xandSOL, but works with **any SPL token** - just change the `TOKEN_MINT` in your `.env` file!

## Overview

This bot automatically trades the **SOL ↔ Token** pair to prevent tokens from becoming "stale" in popular wallets like Phantom, Solflare, and Backpack.

**Trading Schedule:**
- **Every even hour (0, 2, 4...):** Buy $10 worth of token using SOL
- **Every odd hour (1, 3, 5...):** Sell ALL tokens back to SOL

**Note:** Bot always starts with a SELL to establish a known state (all in SOL), preventing getting stuck with tokens if stopped.

**Automatic Token Detection:** The bot fetches token name and symbol from Jupiter's token list on startup, so logs will show the actual token name instead of just the mint address.

**Key Features:**
- ✅ **Generic Token Support** - Automatically fetches token name/symbol from Jupiter
- ✅ Trades **SOL ↔ Token** pair directly (not USDC)
- ✅ Auto gas management (maintains 0.02 SOL minimum)
- ✅ Auto-converts USDC to SOL when trading balance is low
- ✅ Ensures minimal token balance ($10) if zero on startup for initial sell
- ✅ Circuit breaker pauses bot after 3 consecutive failures
- ✅ Real-time USD value display for all balances
- ✅ Jupiter Aggregator for best swap routes
- ✅ Helius RPC for high-performance connectivity

## Setup on Linux (or Windows)

1. **Copy Files**:
   Transfer this directory to your target machine.

2. **Install Dependencies**:
   ```bash
   npm install
   ```

3. **Configuration**:
   Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
   Edit `.env` and configure:
   - `RPC_URL`: (Already set to Helius Mainnet)
   - `PRIVATE_KEY`: Paste your wallet private key (Array format `[1,2,3...]`)
   - `TOKEN_MINT`: SPL token mint address (default: xandSOL)
   - `TRADE_AMOUNT_USD`: USD amount per trade (default: 10)
   - `SLIPPAGE_BPS`: Slippage tolerance in basis points (default 10 = 0.1%)
   - `JUP_API_KEY`: Your Jupiter API key (optional for lite-api)

4. **Fund Wallet**:
   - Send SOL for trading (~0.5 SOL recommended)
   - Send USDC as backup (used to buy SOL if balance runs low)

5. **Build**:
   ```bash
   npm run build
   ```

6. **Run**:
   ```bash
   npm start
   ```

## PM2 Setup (Recommended for 24/7)

```bash
npm install -g pm2
pm2 start dist/index.js --name "xandsol-bot"
pm2 save
pm2 startup  # Follow the instructions to enable auto-start
```

## Logs
The bot logs to console. If using PM2, view logs with:
```bash
pm2 logs xandsol-bot
```

## How It Works

1. **Startup Check:** Ensures minimum SOL balance and buys $10 of token if zero (for initial sell)
2. **Price Discovery:** Fetches real-time SOL and token prices from Jupiter (with fallback)
3. **Buy Cycle:** Converts $10 worth of SOL to token (every even hour)
4. **Sell Cycle:** Sells ALL token balance back to SOL (every odd hour) - ensures known state
5. **Auto Gas:** Maintains minimum 0.02 SOL for transaction fees, auto-tops up from USDC if needed
6. **Auto Balance:** Converts $50 USDC to SOL when trading balance drops, retries failed trades
7. **Route Handling:** Gracefully skips cycles when no route available (e.g., Sanctum LST routing early in epoch)
8. **Circuit Breaker:** Pauses bot after 3 consecutive failures to prevent runaway gas costs
9. **USD Tracking:** Displays real-time USD values for all SOL, token, and USDC balances
10. **Scheduling:** Cron runs trades every hour alternating buy/sell

## Safety Features

- **Circuit Breaker:** Automatically pauses after 3 consecutive failures
- **Slippage Retry:** Automatically retries up to 3 times (30s apart) on slippage errors
- **Low Slippage:** Default 0.1% slippage tolerance (configurable)
- **Balance Checks:** Validates sufficient funds before every trade
- **Retry Logic:** Attempts USDC→SOL conversion and retries if initial trade fails
- **Graceful Route Handling:** Skips cycles when no trading route available (e.g., Sanctum LST routing early in epoch)
- **Gas Protection:** Always reserves 0.02 SOL minimum for transaction fees
- **USD Value Tracking:** All balances shown in both native units and USD

## Troubleshooting

### "No trading route available" / "COULD_NOT_FIND_ANY_ROUTE"

This is **expected behavior** for Liquid Staking Tokens (LSTs) like xandSOL that use Sanctum's router:

- **Sanctum LST routing may not be active early in each epoch**
- The bot will **gracefully skip that cycle** and retry on the next scheduled hour
- This is **not a failure** - the circuit breaker will not trigger
- Once Sanctum routing becomes available (usually after the first few minutes of the epoch), trades will resume normally

**What you'll see:**
```
⏳ No trading route available (Sanctum LST routing may not be active yet). Will retry next cycle.
⏭️  Skipping this BUY cycle. Will retry on next scheduled cycle.
```

**No action needed** - just let the bot continue running!
