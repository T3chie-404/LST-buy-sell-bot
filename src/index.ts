import cron from 'node-cron';
import axios from 'axios';
import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import { CONNECTION, WALLET, TOKEN_MINT, USDC_MINT, SOL_MINT, TRADE_AMOUNT_USD } from './config';
import { getQuote, getSwapTransaction, executeSwap } from './jupiter';

const MIN_SOL_BALANCE = 0.02 * LAMPORTS_PER_SOL;
const MIN_TRADING_SOL = 0.1 * LAMPORTS_PER_SOL; // Keep at least 0.1 SOL for trading
const TOP_UP_SOL_AMOUNT = 0.15 * LAMPORTS_PER_SOL; // Top up 0.15 SOL when low
const FALLBACK_SOL_PRICE = 240; // Safe fallback if API fails
const INITIAL_XANDSOL_USD = 10; // Initial xandSOL balance for startup (will be sold immediately)
const MAX_SLIPPAGE_RETRIES = 3; // Max retries for slippage errors
const SLIPPAGE_RETRY_DELAY = 30 * 1000; // 30 seconds between slippage retries

// Failure tracking for circuit breaker
let consecutiveFailures = 0;
const MAX_CONSECUTIVE_FAILURES = 3;
let isPaused = false;

// Token metadata cache
let tokenSymbol: string = 'TOKEN';
let tokenName: string = 'Unknown Token';

// Helper to get raw token balance
async function getTokenBalance(mint: PublicKey): Promise<number> {
  try {
    const accounts = await CONNECTION.getParsedTokenAccountsByOwner(WALLET.publicKey, { mint });
    if (accounts.value.length === 0) return 0;
    // We need raw amount for Jupiter
    return parseInt(accounts.value[0].account.data.parsed.info.tokenAmount.amount);
  } catch (error) {
    console.error('Error fetching token balance:', error);
    return 0;
  }
}

// Helper to get UI token balance (human readable)
async function getUiTokenBalance(mint: PublicKey): Promise<number> {
  try {
    const accounts = await CONNECTION.getParsedTokenAccountsByOwner(WALLET.publicKey, { mint });
    if (accounts.value.length === 0) return 0;
    return accounts.value[0].account.data.parsed.info.tokenAmount.uiAmount;
  } catch (error) {
    return 0;
  }
}

// Get current SOL price in USD
async function getSolPrice(): Promise<number> {
  try {
    const priceResponse = await axios.get(`https://lite-api.jup.ag/price/v3?ids=${SOL_MINT.toString()}`, { timeout: 5000 });
    return priceResponse.data[SOL_MINT.toString()].usdPrice;
  } catch (e) {
    console.warn('Failed to fetch SOL price, using fallback: $' + FALLBACK_SOL_PRICE);
    return FALLBACK_SOL_PRICE;
  }
}

// Get current token price in USD
async function getTokenPrice(): Promise<number> {
  try {
    const priceResponse = await axios.get(`https://lite-api.jup.ag/price/v3?ids=${TOKEN_MINT.toString()}`, { timeout: 5000 });
    const price = priceResponse.data[TOKEN_MINT.toString()]?.usdPrice;
    if (!price) {
      console.warn(`${tokenSymbol} price not found, using SOL price as fallback`);
      return await getSolPrice();
    }
    return price;
  } catch (e) {
    console.warn(`Failed to fetch ${tokenSymbol} price, using SOL price as fallback`);
    return await getSolPrice();
  }
}

// Fetch token metadata from Jupiter
async function fetchTokenMetadata(): Promise<void> {
  try {
    console.log('Fetching token metadata...');
    const response = await axios.get('https://token.jup.ag/strict', { timeout: 10000 });
    const tokens = response.data;
    
    const token = tokens.find((t: any) => t.address === TOKEN_MINT.toString());
    
    if (token) {
      tokenSymbol = token.symbol || 'TOKEN';
      tokenName = token.name || 'Unknown Token';
      console.log(`✅ Token identified: ${tokenName} (${tokenSymbol})`);
    } else {
      console.warn(`⚠️ Token ${TOKEN_MINT.toString()} not found in Jupiter token list. Using generic names.`);
      tokenSymbol = 'TOKEN';
      tokenName = TOKEN_MINT.toString().substring(0, 8) + '...';
    }
  } catch (error) {
    console.warn('Failed to fetch token metadata, using generic names.');
    tokenSymbol = 'TOKEN';
    tokenName = TOKEN_MINT.toString().substring(0, 8) + '...';
  }
}

async function ensureSolBalance(): Promise<boolean> {
  try {
    const solBalance = await CONNECTION.getBalance(WALLET.publicKey);
    const solPrice = await getSolPrice();
    const solUsdValue = (solBalance / LAMPORTS_PER_SOL) * solPrice;
    
    if (solBalance < MIN_SOL_BALANCE) {
      console.log(`⚠️ SOL balance low: ${(solBalance / LAMPORTS_PER_SOL).toFixed(4)} SOL ($${solUsdValue.toFixed(2)}). Swapping USDC for SOL...`);
      
      // Calculate USDC needed for 0.15 SOL top-up
      const usdcNeeded = (TOP_UP_SOL_AMOUNT / LAMPORTS_PER_SOL) * solPrice;
      const usdcRawAmount = Math.floor(usdcNeeded * 1_000_000);

      console.log(`Swapping $${usdcNeeded.toFixed(2)} USDC for ${(TOP_UP_SOL_AMOUNT / LAMPORTS_PER_SOL).toFixed(2)} SOL`);

      // Check USDC Balance
      const usdcBalance = await getTokenBalance(USDC_MINT);
      if (usdcBalance < usdcRawAmount) {
        console.error(`❌ Insufficient USDC to top up SOL. Have: $${(usdcBalance / 1_000_000).toFixed(2)}, Need: $${usdcNeeded.toFixed(2)}`);
        return false;
      }

      const quote = await getQuote(USDC_MINT.toString(), SOL_MINT.toString(), usdcRawAmount);
      if (!quote) return false;

      const swapTx = await getSwapTransaction(quote);
      if (!swapTx) return false;

      const result = await executeSwap(swapTx);
      if (result.txid) {
        console.log(`✅ SOL Top-up Successful! TX: https://solscan.io/tx/${result.txid}`);
        // Wait for transaction to settle
        await new Promise(resolve => setTimeout(resolve, 3000));
        return true;
      } else {
        console.error('❌ SOL Top-up Failed.');
        return false;
      }
    }
    return true;
  } catch (error) {
    console.error('Error checking/topping up SOL balance:', error);
    return false;
  }
}

async function buyToken() {
  if (isPaused) {
    console.error(`🛑 Bot paused due to ${consecutiveFailures} consecutive failures. Manual intervention required.`);
    return;
  }

  console.log(`[${new Date().toISOString()}] Starting BUY cycle (SOL -> ${tokenSymbol})...`);
  
  // Check SOL balance for gas
  const gasCheckOk = await ensureSolBalance();
  if (!gasCheckOk) {
    consecutiveFailures++;
    checkCircuitBreaker();
    return;
  }

  // 1. Get SOL price to calculate amount
  const solPrice = await getSolPrice();

  // 2. Calculate SOL amount for $10 trade
  const solAmount = TRADE_AMOUNT_USD / solPrice;
  const lamports = Math.floor(solAmount * LAMPORTS_PER_SOL);
  
  console.log(`Buying $${TRADE_AMOUNT_USD} worth of ${tokenSymbol} (~${solAmount.toFixed(4)} SOL)`);

  // 3. Check SOL Balance (need gas + trade amount)
  let solBalance = await CONNECTION.getBalance(WALLET.publicKey);
  const requiredSol = lamports + MIN_SOL_BALANCE;
  const solBalanceUsd = (solBalance / LAMPORTS_PER_SOL) * solPrice;
  
  if (solBalance < requiredSol) {
    console.error(`❌ Insufficient SOL balance. Have: ${(solBalance / LAMPORTS_PER_SOL).toFixed(4)} SOL ($${solBalanceUsd.toFixed(2)}), Need: ${(requiredSol / LAMPORTS_PER_SOL).toFixed(4)} SOL ($${((requiredSol / LAMPORTS_PER_SOL) * solPrice).toFixed(2)})`);
    console.log('💡 Converting USDC to SOL for trading...');
    const converted = await convertUsdcToSol();
    if (!converted) {
      consecutiveFailures++;
      checkCircuitBreaker();
      return;
    }
    // Re-check balance after conversion
    solBalance = await CONNECTION.getBalance(WALLET.publicKey);
    if (solBalance < requiredSol) {
      console.error('❌ Still insufficient SOL after conversion. Skipping trade.');
      consecutiveFailures++;
      checkCircuitBreaker();
      return;
    }
  }

  // 4. Get Quote and execute with slippage retry logic
  for (let attempt = 1; attempt <= MAX_SLIPPAGE_RETRIES; attempt++) {
    if (attempt > 1) {
      console.log(`⏳ Retry attempt ${attempt}/${MAX_SLIPPAGE_RETRIES} in 30 seconds...`);
      await new Promise(resolve => setTimeout(resolve, SLIPPAGE_RETRY_DELAY));
    }

    const quote = await getQuote(SOL_MINT.toString(), TOKEN_MINT.toString(), lamports);
    if (!quote) {
      // No route found - this is expected early in epoch for Sanctum LSTs
      // Don't count as failure, just skip this cycle
      console.log('⏭️  Skipping this BUY cycle. Will retry on next scheduled cycle.');
      return;
    }

    const swapTx = await getSwapTransaction(quote);
    if (!swapTx) {
      if (attempt === MAX_SLIPPAGE_RETRIES) {
        consecutiveFailures++;
        checkCircuitBreaker();
      }
      continue;
    }

    const result = await executeSwap(swapTx);
    if (result.txid) {
      console.log(`✅ Buy Successful! TX: https://solscan.io/tx/${result.txid}`);
      consecutiveFailures = 0; // Reset on success
      return;
    } else if (result.isSlippageError) {
      console.warn(`⚠️ Slippage error on attempt ${attempt}/${MAX_SLIPPAGE_RETRIES}`);
      if (attempt < MAX_SLIPPAGE_RETRIES) {
        continue; // Retry on slippage
      }
    }
    
    // Non-slippage error or final attempt failed
    if (attempt === MAX_SLIPPAGE_RETRIES) {
      console.error('❌ Buy Failed after all retries.');
      consecutiveFailures++;
      checkCircuitBreaker();
    }
  }
}

async function sellToken() {
  if (isPaused) {
    console.error(`🛑 Bot paused due to ${consecutiveFailures} consecutive failures. Manual intervention required.`);
    return;
  }

  console.log(`[${new Date().toISOString()}] Starting SELL cycle (${tokenSymbol} -> SOL)...`);

  // Check SOL balance for gas
  const gasCheckOk = await ensureSolBalance();
  if (!gasCheckOk) {
    consecutiveFailures++;
    checkCircuitBreaker();
    return;
  }

  // 1. Get token balance
  const balance = await getTokenBalance(TOKEN_MINT);
  const tokenUi = await getUiTokenBalance(TOKEN_MINT);
  const tokenPrice = await getTokenPrice();
  const tokenUsd = tokenUi * tokenPrice;
  
  if (balance === 0) {
    console.log(`No ${tokenSymbol} balance to sell.`);
    return;
  }
  console.log(`Selling ${tokenUi.toFixed(4)} ${tokenSymbol} ($${tokenUsd.toFixed(2)})...`);

  // 2. Get Quote and execute with slippage retry logic
  for (let attempt = 1; attempt <= MAX_SLIPPAGE_RETRIES; attempt++) {
    if (attempt > 1) {
      console.log(`⏳ Retry attempt ${attempt}/${MAX_SLIPPAGE_RETRIES} in 30 seconds...`);
      await new Promise(resolve => setTimeout(resolve, SLIPPAGE_RETRY_DELAY));
    }

    const quote = await getQuote(TOKEN_MINT.toString(), SOL_MINT.toString(), balance);
    if (!quote) {
      // No route found - this is expected early in epoch for Sanctum LSTs
      // Don't count as failure, just skip this cycle
      console.log('⏭️  Skipping this SELL cycle. Will retry on next scheduled cycle.');
      return;
    }

    const swapTx = await getSwapTransaction(quote);
    if (!swapTx) {
      if (attempt === MAX_SLIPPAGE_RETRIES) {
        consecutiveFailures++;
        checkCircuitBreaker();
      }
      continue;
    }

    const result = await executeSwap(swapTx);
    if (result.txid) {
      console.log(`✅ Sell Successful! TX: https://solscan.io/tx/${result.txid}`);
      consecutiveFailures = 0; // Reset on success
      return;
    } else if (result.isSlippageError) {
      console.warn(`⚠️ Slippage error on attempt ${attempt}/${MAX_SLIPPAGE_RETRIES}`);
      if (attempt < MAX_SLIPPAGE_RETRIES) {
        continue; // Retry on slippage
      }
    }
    
    // Non-slippage error or final attempt failed
    if (attempt === MAX_SLIPPAGE_RETRIES) {
      console.error('❌ Sell Failed after all retries.');
      consecutiveFailures++;
      checkCircuitBreaker();
    }
  }
}

async function convertUsdcToSol(): Promise<boolean> {
  try {
    console.log('💱 Converting USDC to SOL for trading balance...');
    
    // Convert $50 USDC to SOL to have enough for several trades
    const usdcAmount = Math.floor(50 * 1_000_000);
    
    const usdcBalance = await getTokenBalance(USDC_MINT);
    if (usdcBalance < usdcAmount) {
      console.error(`❌ Insufficient USDC. Have: $${(usdcBalance / 1_000_000).toFixed(2)}, Need: $50.00`);
      return false;
    }

    const quote = await getQuote(USDC_MINT.toString(), SOL_MINT.toString(), usdcAmount);
    if (!quote) return false;

    const swapTx = await getSwapTransaction(quote);
    if (!swapTx) return false;

    const result = await executeSwap(swapTx);
    if (result.txid) {
      console.log(`✅ Converted $50 USDC to SOL. TX: https://solscan.io/tx/${result.txid}`);
      // Wait for transaction to settle
      await new Promise(resolve => setTimeout(resolve, 3000));
      return true;
    }
    return false;
  } catch (error) {
    console.error('Error converting USDC to SOL:', error);
    return false;
  }
}

function checkCircuitBreaker() {
  if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    isPaused = true;
    console.error(`🚨 CIRCUIT BREAKER TRIGGERED! Bot paused after ${consecutiveFailures} consecutive failures.`);
    console.error(`🚨 Manual intervention required. Check balances, API connectivity, and restart bot.`);
  }
}

// Main Scheduler
async function startScheduler() {
  // Fetch token metadata first
  await fetchTokenMetadata();
  
  console.log(`🤖 ${tokenName} Trading Bot Started`);
  console.log(`Wallet: ${WALLET.publicKey.toString()}`);
  console.log(`Target Token: ${tokenName} (${tokenSymbol})`);
  console.log(`Token Address: ${TOKEN_MINT.toString()}`);
  console.log(`Trading Pair: SOL ↔ ${tokenSymbol}`);
  console.log('Schedule: Buy every even hour, Sell every odd hour.');
  console.log('Gas Check: Will ensure min 0.02 SOL before every trade.');

  // Buy at minute 0 of every even hour (0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22)
  cron.schedule('0 0,2,4,6,8,10,12,14,16,18,20,22 * * *', () => {
    buyToken();
  });

  // Sell at minute 0 of every odd hour (1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23)
  cron.schedule('0 1,3,5,7,9,11,13,15,17,19,21,23 * * *', () => {
    sellToken();
  });
  
  // Run startup check asynchronously
  checkStartupAndInitialTrade();
}

async function checkStartupAndInitialTrade() {
  // Wait for startup checks to complete
  await checkStartup();
  
  // Always SELL first to establish known state (all in SOL)
  // This prevents getting stuck with tokens if bot stops
  console.log(`⏱️  First trade (SELL) will execute in 15 seconds to establish known state. Press Ctrl+C to cancel.`);
  
  await new Promise(resolve => setTimeout(resolve, 15 * 1000));
  
  console.log(`⏰ 15-second delay complete. Executing initial SELL to convert all ${tokenSymbol} → SOL...`);
  await sellToken();
  
  console.log('✅ Known state established: All holdings in SOL. Normal schedule will begin.');
}

async function checkStartup() {
    // Get all prices
    const solPrice = await getSolPrice();
    const tokenPrice = await getTokenPrice();
    
    // Check SOL balance
    const solBalance = await CONNECTION.getBalance(WALLET.publicKey);
    const solUsd = (solBalance / LAMPORTS_PER_SOL) * solPrice;
    console.log(`Current SOL Balance: ${(solBalance / LAMPORTS_PER_SOL).toFixed(4)} SOL ($${solUsd.toFixed(2)})`);
    
    if (solBalance < MIN_SOL_BALANCE) {
        console.warn('⚠️ Warning: SOL balance is below 0.02 SOL. Auto-topup will run now...');
        await ensureSolBalance();
    }

    // Check USDC balance
    const usdcBalance = await getUiTokenBalance(USDC_MINT);
    console.log(`Current USDC Balance: $${usdcBalance.toFixed(2)}`);

    // Check token balance
    const tokenBalance = await getUiTokenBalance(TOKEN_MINT);
    const tokenUsd = tokenBalance * tokenPrice;
    console.log(`Current ${tokenSymbol} Balance: ${tokenBalance.toFixed(4)} ${tokenSymbol} ($${tokenUsd.toFixed(2)})`);

    // Ensure at least $10 worth of token for initial sell (if zero)
    await ensureMinimalToken(tokenBalance, tokenPrice);
}

async function ensureMinimalToken(currentBalance: number, tokenPrice: number) {
    try {
        // Calculate current USD value
        const currentUsdValue = currentBalance * tokenPrice;
        
        // Only buy if we have ZERO tokens (need something to sell on first trade)
        if (currentBalance === 0 || currentBalance < 0.001) {
            console.log(`💰 No ${tokenSymbol} balance. Buying $${INITIAL_XANDSOL_USD} for initial SELL trade...`);
            
            // Get SOL price
            const solPrice = await getSolPrice();

            // Calculate SOL amount needed for $10 purchase
            const solAmount = INITIAL_XANDSOL_USD / solPrice;
            const lamports = Math.floor(solAmount * LAMPORTS_PER_SOL);
            
            // Check if we have enough SOL
            let solBalance = await CONNECTION.getBalance(WALLET.publicKey);
            if (solBalance < lamports + MIN_SOL_BALANCE) {
                console.log('💱 Insufficient SOL for initial purchase. Converting USDC to SOL first...');
                const converted = await convertUsdcToSol();
                if (!converted) {
                    console.error('❌ Failed to convert USDC to SOL for initial purchase.');
                    return;
                }
                // Re-check balance
                solBalance = await CONNECTION.getBalance(WALLET.publicKey);
            }

            const quote = await getQuote(SOL_MINT.toString(), TOKEN_MINT.toString(), lamports);
            if (!quote) {
                console.warn('⏳ No trading route for initial purchase (Sanctum may not be active yet). Skipping initial buy.');
                return;
            }

            const swapTx = await getSwapTransaction(quote);
            if (!swapTx) {
                console.error('❌ Failed to get initial purchase swap transaction');
                return;
            }

            const result = await executeSwap(swapTx);
            if (result.txid) {
                console.log(`✅ Initial Purchase Successful! Bought $${INITIAL_XANDSOL_USD} worth of ${tokenSymbol} using ${solAmount.toFixed(4)} SOL`);
                console.log(`   TX: https://solscan.io/tx/${result.txid}`);
                // Wait for transaction to settle
                await new Promise(resolve => setTimeout(resolve, 3000));
            } else {
                console.error('❌ Initial Purchase Failed.');
            }
        } else {
            console.log(`✅ ${tokenSymbol} balance available: ${currentBalance.toFixed(4)} ${tokenSymbol} ($${currentUsdValue.toFixed(2)}). Ready for initial SELL.`);
        }
    } catch (error) {
        console.error(`Error during initial ${tokenSymbol} check:`, error);
    }
}

startScheduler();
