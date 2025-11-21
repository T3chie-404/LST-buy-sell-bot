# xandSOL Buy-Sell Bot

A simple trading bot to maintain price freshness for xandSOL by executing alternating buy and sell trades on the **SOL/xandSOL pair** using the Jupiter Aggregator.

## Overview

This bot automatically trades the **SOL ↔ xandSOL** pair to prevent the token from becoming "stale" in popular wallets like Phantom, Solflare, and Backpack.

**Trading Schedule:**
- **Every even hour (0, 2, 4...):** Buy $10 worth of xandSOL using SOL
- **Every odd hour (1, 3, 5...):** Sell xandSOL back to SOL

**Key Features:**
- ✅ Trades **SOL ↔ xandSOL** pair directly (not USDC)
- ✅ Auto gas management (maintains 0.02 SOL minimum)
- ✅ Auto-converts USDC to SOL when trading balance is low
- ✅ Rebalances to maintain minimum $30 xandSOL on startup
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
   - `JUP_API_KEY`: Your Jupiter API key (get one at station.jup.ag)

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

1. **Startup Check:** Ensures minimum SOL balance and rebalances xandSOL if needed
2. **Price Discovery:** Fetches real-time SOL prices from Jupiter
3. **Buy Cycle:** Converts $10 worth of SOL to xandSOL
4. **Sell Cycle:** Sells all xandSOL balance back to SOL
5. **Auto Gas:** Maintains minimum 0.02 SOL for transaction fees
6. **Auto Balance:** Converts USDC to SOL when trading balance drops
7. **Scheduling:** Cron runs trades every hour alternating buy/sell
