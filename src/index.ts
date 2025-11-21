import cron from 'node-cron';
import axios from 'axios';
import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import { CONNECTION, WALLET, TOKEN_MINT, USDC_MINT, SOL_MINT, TRADE_AMOUNT_USD } from './config';
import { getQuote, getSwapTransaction, executeSwap } from './jupiter';

const MIN_SOL_BALANCE = 0.02 * LAMPORTS_PER_SOL;
const MIN_TRADING_SOL = 0.1 * LAMPORTS_PER_SOL; // Keep at least 0.1 SOL for trading
const TOP_UP_SOL_AMOUNT = 0.15 * LAMPORTS_PER_SOL; // Top up 0.15 SOL when low
const FALLBACK_SOL_PRICE = 240; // Safe fallback if API fails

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

async function ensureSolBalance() {
  try {
    const solBalance = await CONNECTION.getBalance(WALLET.publicKey);
    if (solBalance < MIN_SOL_BALANCE) {
      console.log(`⚠️ SOL balance low (${solBalance / LAMPORTS_PER_SOL} SOL). Swapping USDC for SOL...`);
      
      let solPrice = FALLBACK_SOL_PRICE;
      try {
          // Try to get SOL price to calculate USDC needed
          // Using V3 API which returns { [mint]: { usdPrice: number } }
          const priceResponse = await axios.get(`https://lite-api.jup.ag/price/v3?ids=${SOL_MINT.toString()}`, { timeout: 5000 });
          // @ts-ignore
          solPrice = priceResponse.data[SOL_MINT.toString()].usdPrice;
      } catch (e) {
          console.warn('Failed to fetch SOL price (DNS/Network), using fallback price: $' + FALLBACK_SOL_PRICE);
      }
      
      // Calculate USDC needed for 0.05 SOL
      const usdcNeeded = (TOP_UP_SOL_AMOUNT / LAMPORTS_PER_SOL) * solPrice;
      const usdcRawAmount = Math.floor(usdcNeeded * 1_000_000);

      console.log(`Swapping ~$${usdcNeeded.toFixed(2)} USDC for 0.05 SOL`);

      // Check USDC Balance
      const usdcBalance = await getTokenBalance(USDC_MINT);
      if (usdcBalance < usdcRawAmount) {
        console.error(`❌ Insufficient USDC to top up SOL. Have: ${usdcBalance}, Need: ${usdcRawAmount}`);
        return;
      }

      const quote = await getQuote(USDC_MINT.toString(), SOL_MINT.toString(), usdcRawAmount);
      if (!quote) return;

      const swapTx = await getSwapTransaction(quote);
      if (!swapTx) return;

      const txid = await executeSwap(swapTx);
      if (txid) {
        console.log(`✅ SOL Top-up Successful! TX: https://solscan.io/tx/${txid}`);
      } else {
        console.error('❌ SOL Top-up Failed.');
      }
    }
  } catch (error) {
    console.error('Error checking/topping up SOL balance:', error);
  }
}

async function buyXandSol() {
  console.log(`[${new Date().toISOString()}] Starting BUY cycle (SOL -> xandSOL)...`);
  
  // Check SOL balance for gas
  await ensureSolBalance();

  // 1. Get SOL price to calculate amount
  let solPrice = FALLBACK_SOL_PRICE;
  try {
    const priceResponse = await axios.get(`https://lite-api.jup.ag/price/v3?ids=${SOL_MINT.toString()}`, { timeout: 5000 });
    solPrice = priceResponse.data[SOL_MINT.toString()].usdPrice;
  } catch (e) {
    console.warn('Failed to fetch SOL price, using fallback: $' + FALLBACK_SOL_PRICE);
  }

  // 2. Calculate SOL amount for $10 trade
  const solAmount = TRADE_AMOUNT_USD / solPrice;
  const lamports = Math.floor(solAmount * LAMPORTS_PER_SOL);
  
  console.log(`Buying $${TRADE_AMOUNT_USD} worth of xandSOL (~${solAmount.toFixed(4)} SOL)`);

  // 3. Check SOL Balance (need gas + trade amount)
  const solBalance = await CONNECTION.getBalance(WALLET.publicKey);
  const requiredSol = lamports + MIN_SOL_BALANCE;
  
  if (solBalance < requiredSol) {
    console.error(`❌ Insufficient SOL balance. Have: ${solBalance / LAMPORTS_PER_SOL}, Need: ${requiredSol / LAMPORTS_PER_SOL}`);
    console.log('💡 Converting USDC to SOL for trading...');
    await convertUsdcToSol();
    return;
  }

  // 4. Get Quote (SOL -> xandSOL)
  const quote = await getQuote(SOL_MINT.toString(), TOKEN_MINT.toString(), lamports);
  if (!quote) return;

  // 5. Swap
  const swapTx = await getSwapTransaction(quote);
  if (!swapTx) return;

  const txid = await executeSwap(swapTx);
  if (txid) {
    console.log(`✅ Buy Successful! TX: https://solscan.io/tx/${txid}`);
  } else {
    console.error('❌ Buy Failed.');
  }
}

async function sellXandSol() {
  console.log(`[${new Date().toISOString()}] Starting SELL cycle (xandSOL -> SOL)...`);

  // Check SOL balance for gas
  await ensureSolBalance();

  // 1. Get xandSOL Balance
  const balance = await getTokenBalance(TOKEN_MINT);
  if (balance === 0) {
    console.log('No xandSOL balance to sell.');
    return;
  }
  console.log(`Selling ${balance} units of xandSOL...`);

  // 2. Get Quote (xandSOL -> SOL)
  const quote = await getQuote(TOKEN_MINT.toString(), SOL_MINT.toString(), balance);
  if (!quote) return;

  // 3. Swap
  const swapTx = await getSwapTransaction(quote);
  if (!swapTx) return;

  const txid = await executeSwap(swapTx);
  if (txid) {
    console.log(`✅ Sell Successful! TX: https://solscan.io/tx/${txid}`);
  } else {
    console.error('❌ Sell Failed.');
  }
}

async function convertUsdcToSol() {
  try {
    console.log('💱 Converting USDC to SOL for trading balance...');
    
    // Convert $50 USDC to SOL to have enough for several trades
    const usdcAmount = Math.floor(50 * 1_000_000);
    
    const usdcBalance = await getTokenBalance(USDC_MINT);
    if (usdcBalance < usdcAmount) {
      console.error(`❌ Insufficient USDC. Have: ${usdcBalance}, Need: ${usdcAmount}`);
      return;
    }

    const quote = await getQuote(USDC_MINT.toString(), SOL_MINT.toString(), usdcAmount);
    if (!quote) return;

    const swapTx = await getSwapTransaction(quote);
    if (!swapTx) return;

    const txid = await executeSwap(swapTx);
    if (txid) {
      console.log(`✅ Converted $50 USDC to SOL. TX: https://solscan.io/tx/${txid}`);
    }
  } catch (error) {
    console.error('Error converting USDC to SOL:', error);
  }
}

// Main Scheduler
function startScheduler() {
  console.log('🤖 xandSOL Bot Started (SOL/xandSOL Trading Mode + Auto-Gas)');
  console.log(`Wallet: ${WALLET.publicKey.toString()}`);
  console.log(`Target Token: ${TOKEN_MINT.toString()}`);
  console.log(`Trading Pair: SOL ↔ xandSOL`);
  console.log('Schedule: Buy every even hour, Sell every odd hour.');
  console.log('Gas Check: Will ensure min 0.02 SOL before every trade.');
  console.log('⏱️  First trade will execute in 15 seconds. Press Ctrl+C to cancel.');

  // Buy at minute 0 of every even hour (0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22)
  cron.schedule('0 0,2,4,6,8,10,12,14,16,18,20,22 * * *', () => {
    buyXandSol();
  });

  // Sell at minute 0 of every odd hour (1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23)
  cron.schedule('0 1,3,5,7,9,11,13,15,17,19,21,23 * * *', () => {
    sellXandSol();
  });
  
  // Run startup check
  checkStartup();

  // Schedule first trade in 15 seconds (force opposite of scheduled time for testing)
  setTimeout(() => {
    const currentHour = new Date().getHours();
    // INVERTED: Do BUY on odd hours, SELL on even hours (opposite of normal)
    if (currentHour % 2 === 0) {
      console.log('⏰ 15-second delay complete. Executing initial SELL...');
      sellXandSol();
    } else {
      console.log('⏰ 15-second delay complete. Executing initial BUY...');
      buyXandSol();
    }
  }, 15 * 1000); // 15 seconds
}

async function checkStartup() {
    const solBalance = await CONNECTION.getBalance(WALLET.publicKey);
    console.log(`Current SOL Balance: ${solBalance / LAMPORTS_PER_SOL} SOL (Required for gas)`);
    
    if (solBalance < MIN_SOL_BALANCE) {
        console.warn('⚠️ Warning: SOL balance is below 0.02 SOL. Auto-topup will run on next cycle.');
        // Try to top up immediately on startup if needed
        await ensureSolBalance();
    }

    const usdcBalance = await getUiTokenBalance(USDC_MINT);
    console.log(`Current USDC Balance: $${usdcBalance}`);

    const xandBalance = await getUiTokenBalance(TOKEN_MINT);
    console.log(`Current xandSOL Balance: ${xandBalance}`);

    // Rebalance to maintain at least $30 worth of xandSOL
    await rebalanceXandSol(xandBalance);
}

async function rebalanceXandSol(currentBalance: number) {
    const MIN_XANDSOL_USD = 30;
    
    try {
        if (currentBalance === 0 || currentBalance < 0.01) {
            console.log(`💰 xandSOL balance too low. Rebalancing to $${MIN_XANDSOL_USD} using SOL...`);
            
            // Get SOL price
            let solPrice = FALLBACK_SOL_PRICE;
            try {
                const priceResponse = await axios.get(`https://lite-api.jup.ag/price/v3?ids=${SOL_MINT.toString()}`, { timeout: 5000 });
                solPrice = priceResponse.data[SOL_MINT.toString()].usdPrice;
            } catch (e) {
                console.warn('Failed to fetch SOL price, using fallback');
            }

            // Calculate SOL amount for $30 worth
            const solAmount = MIN_XANDSOL_USD / solPrice;
            const lamports = Math.floor(solAmount * LAMPORTS_PER_SOL);
            
            // Check if we have enough SOL
            const solBalance = await CONNECTION.getBalance(WALLET.publicKey);
            if (solBalance < lamports + MIN_SOL_BALANCE) {
                console.log('💱 Insufficient SOL for rebalancing. Converting USDC to SOL first...');
                await convertUsdcToSol();
                // Wait a moment for the transaction to settle
                await new Promise(resolve => setTimeout(resolve, 3000));
            }

            const quote = await getQuote(SOL_MINT.toString(), TOKEN_MINT.toString(), lamports);
            if (!quote) {
                console.error('❌ Failed to get rebalance quote');
                return;
            }

            const swapTx = await getSwapTransaction(quote);
            if (!swapTx) {
                console.error('❌ Failed to get rebalance swap transaction');
                return;
            }

            const txid = await executeSwap(swapTx);
            if (txid) {
                console.log(`✅ Rebalance Successful! Bought $${MIN_XANDSOL_USD} worth of xandSOL using ${solAmount.toFixed(4)} SOL`);
                console.log(`   TX: https://solscan.io/tx/${txid}`);
            } else {
                console.error('❌ Rebalance Failed.');
            }
        } else {
            console.log(`✅ xandSOL balance sufficient (${currentBalance}). No rebalancing needed.`);
        }
    } catch (error) {
        console.error('Error during rebalancing:', error);
    }
}

startScheduler();
