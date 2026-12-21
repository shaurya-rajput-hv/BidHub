import type { BidReply } from "../types/auction.types";

// One press of "Place bid". The ID stays the same however often it is sent, so it
// counts once, with the earliest time at which it arrived.
export interface PendingBid {
  bidId: string;
  auctionId: string;
  userId: string;
  amount: number; // paise
}

const KEY = "bidhub:pending-bid";

// Kept in the tab, so that a refresh goes on with the same bid.
export function rememberBid(bid: PendingBid) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(bid));
  } catch {
    // Storage is full or blocked. Only a refresh would lose the bid.
  }
}

export function forgetBid() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing was stored.
  }
}

export function findPendingBid(auctionId: string, userId: string): PendingBid | null {
  try {
    const bid = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as PendingBid | null;
    return bid?.auctionId === auctionId && bid.userId === userId ? bid : null;
  } catch {
    return null;
  }
}

// While bidding is open, a lost tie is believed after this many answers. The bidder
// must not be kept from bidding higher, and the servers read the log all the time.
const TIES_TO_BELIEVE = 3;

// An answer to a resent bid that can still change: an earlier copy may be waiting in
// Nginx's log with an earlier time. It is judged before the auction closes.
const isTooLate = (reply: BidReply) =>
  reply.status === "REJECTED" && reply.reason === "TOO_LATE";
const isLostTie = (reply: BidReply, amount: number) =>
  reply.status === "REJECTED" && reply.reason === "BID_TOO_LOW" && reply.highestBid === amount;

interface SettleOptions {
  bid: PendingBid;
  alreadySent: boolean; // before a refresh
  send: (bid: PendingBid, resent: boolean) => Promise<BidReply>;
  isFinalError: (error: unknown) => boolean;
  onUnknown: () => void; // no real answer yet
  signal: AbortSignal;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Send the bid until there is a real answer. "We don't know" is never "rejected".
// Returns null when the page is left; the bid is then still remembered.
export async function settleBid({
  bid,
  alreadySent,
  send,
  isFinalError,
  onUnknown,
  signal,
}: SettleOptions): Promise<BidReply | null> {
  let ties = 0;

  for (let attempt = alreadySent ? 1 : 0; !signal.aborted; attempt++) {
    const resent = attempt > 0;

    try {
      const reply = await send(bid, resent);
      const unsure = isTooLate(reply) ||
        (isLostTie(reply, bid.amount) && ++ties < TIES_TO_BELIEVE);
      if (!resent || !unsure) return reply;
    } catch (error) {
      if (isFinalError(error)) throw error;
    }

    onUnknown();
    // Longer each time, and a little random, so that not everybody asks at once.
    await wait(Math.min(attempt + 1, 5) * 1_000 * (0.75 + Math.random() / 2));
  }

  return null;
}
