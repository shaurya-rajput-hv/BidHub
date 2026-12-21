import { money } from "../lib/money";
import type { AuctionBid } from "../types/auction.types";

interface BidHistoryProps {
  bids: AuctionBid[]; // newest first
  bidCount: number;
  userId: string | undefined;
  hasOlder: boolean;
  onShowOlder: () => void;
}

// With milliseconds, because they can decide between equal bids.
const time = new Intl.DateTimeFormat(undefined, {
  hour: "numeric", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3,
});

export function BidHistory({ bids, bidCount, userId, hasOlder, onShowOlder }: BidHistoryProps) {
  return <section className="history">
    <div className="row">
      <h2>Bid history</h2>
      <small>{bidCount === 1 ? "1 bid" : `${bidCount} bids`}</small>
    </div>
    {bids.length === 0 ? <p className="empty">No bids yet.</p> : <ul>
      {bids.map((bid, i) => {
        const mine = bid.bidder.id === userId;
        return <li key={bid.bidNumber} className={i === 0 ? "newest" : undefined}>
          <span className={mine ? "paddle mine" : "paddle"}>#{bid.bidder.number}</span>
          <span>{bid.bidder.name}{mine && " (you)"}</span>
          <time dateTime={bid.receivedAt}>{time.format(new Date(bid.receivedAt))}</time>
          <strong>{money(bid.amount)}</strong>
        </li>;
      })}
    </ul>}
    {hasOlder && <button className="secondary wide" onClick={onShowOlder}>Show older bids</button>}
  </section>;
}
