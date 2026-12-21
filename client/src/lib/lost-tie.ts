import type { AuctionBid, AuctionBidder } from "../types/auction.types";
import { money } from "./money";

// Why somebody else won with the same amount as this user. Null when it was no tie.
export function explainLostTie(bids: AuctionBid[], winner: AuctionBidder, price: number, userId: string) {
  const bidOf = (id: string) => bids.find((bid) => bid.bidder.id === id && bid.amount === price);
  const theirs = bidOf(winner.id);
  const mine = bidOf(userId);
  if (winner.id === userId || !theirs || !mine) return null;

  const seconds = (Date.parse(mine.receivedAt) - Date.parse(theirs.receivedAt)) / 1_000;
  const reason = seconds > 0
    ? `That bid reached us ${seconds} second${seconds === 1 ? "" : "s"} before yours.`
    : seconds === 0
      ? `Both bids reached us at the same moment, and #${winner.number} is the lower bidder number.`
      : "That bid reached us before yours."; // this page missed a corrected time

  return `${winner.name} won with the same amount, ${money(price)}. ${reason}`;
}
