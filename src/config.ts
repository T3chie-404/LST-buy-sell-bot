import { Keypair, Connection, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import dotenv from 'dotenv';

dotenv.config();

export const RPC_URL = process.env.RPC_URL || 'https://api.mainnet-beta.solana.com';
export const PRIVATE_KEY = process.env.PRIVATE_KEY || '';
export const TOKEN_MINT = new PublicKey(process.env.TOKEN_MINT || 'XAnDeUmMcqFyCdef9jzpNgtZPjTj3xUMj9eXKn2reFN');
export const TRADE_AMOUNT_USD = parseFloat(process.env.TRADE_AMOUNT_USD || '10');
export const SLIPPAGE_BPS = parseInt(process.env.SLIPPAGE_BPS || '10'); // 0.1%

if (!PRIVATE_KEY) {
  console.error('PRIVATE_KEY is missing in .env');
  process.exit(1);
}

// Decode private key (handle both array string and base58)
let secretKey: Uint8Array;
if (PRIVATE_KEY.trim().startsWith('[') && PRIVATE_KEY.trim().endsWith(']')) {
    try {
        secretKey = Uint8Array.from(JSON.parse(PRIVATE_KEY));
    } catch (e) {
        console.error('Failed to parse private key array', e);
        process.exit(1);
    }
} else {
    try {
        secretKey = bs58.decode(PRIVATE_KEY);
    } catch (e) {
        console.error('Failed to decode base58 private key', e);
        process.exit(1);
    }
}

export const WALLET = Keypair.fromSecretKey(secretKey);
export const CONNECTION = new Connection(RPC_URL, 'confirmed');
export const USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
export const SOL_MINT = new PublicKey('So11111111111111111111111111111111111111112');
