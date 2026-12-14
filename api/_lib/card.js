/* $RESET's ticker and picture, for the pill on the home page: the same lookup as any coin reset didn't launch
   (api/_lib/token.js: Helius, the coin's own metadata on Solana, DexScreener and Jupiter). Never slow: after 4 seconds the
   page just gets no card and shows the ticker it has. */
import { tokenInfo } from './token.js';

const within = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);

export async function coinCard(mint) {
  if (!mint) return null;
  const v = await within(tokenInfo(mint), 4000);
  return v && (v.symbol || v.image) ? { symbol: v.symbol || '', name: v.name || '', image: v.image || null, images: v.images || [] } : null;
}
