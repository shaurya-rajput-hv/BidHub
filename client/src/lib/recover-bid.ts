import type { Auction, BidReply } from "../types/auction.types";

export type BidOutcome =
  | BidReply
  | { status: "OUTBID"; currentPrice: number }
  | { status: "UNKNOWN" };

interface RecoverOptions {
  amount: number;
  userId: string | undefined;
  readAuction: () => Promise<Auction>; // straight from the database
  sendAgain: () => Promise<BidReply>;
  isLostReply: (error: unknown) => boolean;
  wait?: () => Promise<unknown>;
  attempts?: number;
}

const oneSecond = () => new Promise((resolve) => setTimeout(resolve, 1_000));

// The reply to a bid was lost, so the bid may or may not have been saved. Look
// at the auction first, and send the bid again only if it can still win.
// Sending it twice is safe: the second one is too low if the first was saved.
export async function recoverBid({
  amount,
  userId,
  readAuction,
  sendAgain,
  isLostReply,
  wait = oneSecond,
  attempts = 8,
}: RecoverOptions): Promise<BidOutcome> {
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await wait();

    try {
      const { status, leadingBidder, currentPrice, minimumNextBid } =
        await readAuction();

      if (leadingBidder && currentPrice === amount && leadingBidder.id === userId) {
        return { status: "ACCEPTED", amount };
      }
      if (amount < minimumNextBid) {
        return leadingBidder && leadingBidder.id !== userId
          ? { status: "OUTBID", currentPrice }
          : { status: "REJECTED", reason: "BID_TOO_LOW", minimumNextBid };
      }
      if (status === "CLOSED") return { status: "UNKNOWN" };
      // On-time bids may still be waiting for their turn. Keep looking.
      if (status === "FINALIZING") continue;

      const reply = await sendAgain();

      // These can be caused by the first copy of this bid, so look again.
      const unclear =
        reply.status === "REJECTED" &&
        ["BID_TOO_LOW", "HIGHER_BID_WAITING", "TOO_LATE", "AUCTION_CLOSED"].includes(
          reply.reason,
        );
      if (!unclear) return reply;
    } catch (error) {
      if (!isLostReply(error)) throw error;
    }
  }

  return { status: "UNKNOWN" };
}
