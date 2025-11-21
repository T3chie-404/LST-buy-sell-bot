# Sanctum LST Routing Behavior

## Overview
xandSOL (and other Sanctum-based LSTs) use a **specialized routing infrastructure** that may not be available immediately at the start of each Solana epoch.

## Expected Behavior

### Early Epoch
- Jupiter's API may return `COULD_NOT_FIND_ANY_ROUTE` error
- This is **NORMAL and EXPECTED** for Sanctum LSTs
- The bot handles this gracefully by:
  - Logging a friendly warning message
  - Skipping that trading cycle
  - **NOT** counting it as a failure
  - **NOT** triggering the circuit breaker
  - Automatically retrying on the next scheduled hour

### Mid/Late Epoch
- Sanctum routing becomes active
- Trades execute normally
- Bot continues its regular BUY/SELL schedule

## Bot Response to Routing Issues

### What You'll See in Logs:
```
⏳ No trading route available (Sanctum LST routing may not be active yet). Will retry next cycle.
⏭️  Skipping this BUY cycle. Will retry on next scheduled cycle.
```

### What the Bot Does:
1. ✅ Gracefully skips the current cycle
2. ✅ Logs informative message
3. ✅ Waits for next scheduled hour
4. ✅ Retries automatically
5. ✅ Does NOT increment failure counter
6. ✅ Does NOT trigger circuit breaker

### Circuit Breaker Still Active For:
- Network errors
- Authentication failures
- Persistent API failures
- Transaction execution failures
- Balance/gas issues

## Why This Happens

**Sanctum's Infrastructure:**
- Sanctum provides liquidity pools for LST ↔ SOL swaps
- Jupiter aggregates routes including Sanctum
- Sanctum's routing may have initialization time at epoch start
- This is a limitation of the Sanctum router, not the bot

**Our Solution:**
The bot is designed to **gracefully handle temporary routing unavailability** without treating it as a critical error.

## No Action Required

Just let the bot run! It will automatically resume trading once Sanctum routing becomes available, typically within the first few minutes of a new epoch.

