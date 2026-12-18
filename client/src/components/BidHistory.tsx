import { money } from "../lib/money";
import type { AuctionBid } from "../types/auction.types";

interface BidHistoryProps {
  bids: AuctionBid[]; // newest first
  bidCount: number;
  userId: string | undefined;
  hasOlder: boolean;
  onShowOlder: () => void;
}

const initials = (name: string) =>
  name.split(" ").map((word) => word[0]).slice(0, 2).join("").toUpperCase();

export function BidHistory({ bids, bidCount, userId, hasOlder, onShowOlder }: BidHistoryProps) {
  return <section className="card history">
    <div className="row">
      <h2>Bid history</h2>
      <small>{bidCount === 1 ? "1 bid" : `${bidCount} bids`}</small>
    </div>
    {bids.length === 0 ? <p className="empty">No bids yet.</p> : <ul>
      {bids.map((bid, i) => {
        const mine = bid.bidder.id === userId;
        return <li key={bid.bidNumber} className={i === 0 ? "newest" : undefined}>
          <span className={mine ? "avatar mine" : "avatar"} aria-hidden="true">{initials(bid.bidder.name)}</span>
          <span className="bidder">
            <span>{bid.bidder.name}{mine && " (you)"}</span>
            <small>{new Date(bid.receivedAt).toLocaleTimeString()}</small>
          </span>
          <strong>{money(bid.amount)}</strong>
        </li>;
      })}
    </ul>}
    {hasOlder && <button className="secondary wide" onClick={onShowOlder}>Show older bids</button>}
  </section>;
}
