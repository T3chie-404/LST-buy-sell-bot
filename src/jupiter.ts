import axios from 'axios';
import { Connection, Keypair, VersionedTransaction } from '@solana/web3.js';
import { WALLET, CONNECTION, SLIPPAGE_BPS } from './config';

// Allow overriding API URL via env var
// Fallback to the lite endpoint if not specified
const JUP_API = process.env.JUP_API_URL || 'https://lite-api.jup.ag/swap/v1';
const JUP_API_KEY = process.env.JUP_API_KEY || '';

export interface QuoteResponse {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  priceImpactPct: string;
  routePlan: any[];
  contextSlot?: number;
  timeTaken?: number;
}

export async function getQuote(
  inputMint: string,
  outputMint: string,
  amount: number // in smallest unit (lamports/atoms)
): Promise<QuoteResponse | null> {
  try {
    const url = `${JUP_API}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${SLIPPAGE_BPS}`;
    const headers: any = {};
    if (JUP_API_KEY) {
      headers['x-api-key'] = JUP_API_KEY;
    }
    const response = await axios.get(url, { headers });
    return response.data;
  } catch (error: any) {
    // Check if it's a routing issue (Sanctum not available yet)
    const errorData = error?.response?.data;
    if (errorData?.errorCode === 'COULD_NOT_FIND_ANY_ROUTE') {
      console.warn('⏳ No trading route available (Sanctum LST routing may not be active yet). Will retry next cycle.');
      return null;
    }
    
    // Other errors
    console.error('Error fetching quote from ' + JUP_API + ':', error?.response?.data || error.message);
    return null;
  }
}

export async function getSwapTransaction(quoteResponse: QuoteResponse): Promise<string | null> {
  try {
    const headers: any = {};
    if (JUP_API_KEY) {
      headers['x-api-key'] = JUP_API_KEY;
    }
    const response = await axios.post(`${JUP_API}/swap`, {
      quoteResponse,
      userPublicKey: WALLET.publicKey.toString(),
      wrapAndUnwrapSol: true,
    }, { headers });
    return response.data.swapTransaction;
  } catch (error) {
    console.error('Error fetching swap transaction:', error);
    return null;
  }
}

export async function executeSwap(swapTransaction: string): Promise<{ txid: string | null, isSlippageError: boolean }> {
  try {
    // deserialize the transaction
    const swapTransactionBuf = Buffer.from(swapTransaction, 'base64');
    var transaction = VersionedTransaction.deserialize(swapTransactionBuf);

    // sign the transaction
    transaction.sign([WALLET]);

    // Execute the transaction
    const rawTransaction = transaction.serialize();
    const txid = await CONNECTION.sendRawTransaction(rawTransaction, {
      skipPreflight: true,
      maxRetries: 2,
    });

    await CONNECTION.confirmTransaction(txid);
    return { txid, isSlippageError: false };
  } catch (error: any) {
    console.error('Error executing swap:', error);
    
    // Check if error is slippage-related
    const errorMsg = error?.message || error?.toString() || '';
    const isSlippageError = errorMsg.toLowerCase().includes('slippage') || 
                           errorMsg.toLowerCase().includes('price impact') ||
                           errorMsg.includes('0x1771'); // Slippage tolerance exceeded
    
    return { txid: null, isSlippageError };
  }
}
