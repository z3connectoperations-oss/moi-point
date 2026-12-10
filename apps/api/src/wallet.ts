// Messages are free for now. Each family can send a set number a month, so one account
// can't run up Moi Point's WhatsApp and SMS bill. Master Admin sets the number, and only
// the server counts. Balances and purchases from the old credit system stay in the wallet
// as history; nothing reads or spends them.
import { today } from './util';

export type Wallet = any;

/** WhatsApp and SMS messages one family can send in a month, until Master Admin changes it. */
export const MONTHLY_MESSAGES = 2000;
export const OVER_LIMIT = 'Not sent · monthly limit reached';

export const emptyWallet = (): Wallet => ({ credits: 0, used: 0, usage: {}, purchases: [], batches: [] });

/** 0 means no limit. */
export const monthlyLimit = (pricing: any) => {
  const v = pricing?.monthLimit;
  return v === undefined || v === null || v === '' ? MONTHLY_MESSAGES : Math.max(0, Math.round(+v) || 0);
};

/** Counts one message for this month. Returns false when the month's limit is used up. */
export function takeMessage(w: Wallet, limit: number, usedBy: string): boolean {
  const k = today().slice(0, 7);
  const n = w.month?.k === k ? +w.month.n || 0 : 0;
  if (limit > 0 && n >= limit) return false;
  w.month = { k, n: n + 1 };
  w.used = (w.used || 0) + 1;
  w.usage = w.usage || {};
  w.usage[usedBy] = (w.usage[usedBy] || 0) + 1;
  return true;
}
