import { BidForm } from "../components/BidForm";
import { BidHistory } from "../components/BidHistory";
import { Countdown } from "../components/Countdown";
import { EndAuction } from "../components/EndAuction";
import { useAuction } from "../hooks/useAuction";
import { useAuth } from "../hooks/useAuth";
import { money } from "../lib/money";
import type { AuctionStatus } from "../types/auction.types";

const STATUS: Record<AuctionStatus, string> = {
  UPCOMING: "Starts soon",
  LIVE: "Live",
  FINALIZING: "Finishing",
  CLOSED: "Ended",
};

const PRICE_LABEL: Record<AuctionStatus, string> = {
  UPCOMING: "Starting price",
  LIVE: "Current price",
  FINALIZING: "Highest bid",
  CLOSED: "Final price",
};

const when = (time: string) =>
  new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export default function AuctionPage() {
  const { auction, bids, clockOffset, connected, error, hasOlder, showOlder } = useAuction();
  const { user } = useAuth();

  if (!auction) return <main role="status">{error || "Loading auction…"}</main>;

  const { status, leadingBidder, bidCount } = auction;
  const isAuctioneer = user?.role === "AUCTIONEER";
  const won = status === "CLOSED" && leadingBidder?.id === user?.id;
  const noBids = bidCount === 0;

  return <main className="auction">
    <div className="about">
      <p className="status-line">
        <span className={`pill ${status.toLowerCase()}`}>{STATUS[status]}</span>
        {status !== "CLOSED" && <small>{error || (connected ? "Updates live" : "Reconnecting. Updates every 2 seconds.")}</small>}
      </p>
      <h1>{auction.title}</h1>
      {auction.description && <p>{auction.description}</p>}
      {auction.imageUrl && <img src={auction.imageUrl} alt={auction.title} />}
    </div>

    <section className="card panel" aria-label="Bidding">
      <div>
        <small>{noBids && status === "LIVE" ? "Starting price" : PRICE_LABEL[status]}</small>
        {/* A new key restarts the highlight when the price changes. */}
        <p className="price" key={auction.currentPrice}>{money(auction.currentPrice)}</p>
      </div>
      <dl>
        <div><dt>{status === "CLOSED" ? "Winner" : "Highest bidder"}</dt>
          <dd>{leadingBidder ? `${leadingBidder.name}${leadingBidder.id === user?.id ? " (you)" : ""}` : "None yet"}</dd></div>
        {status === "UPCOMING" && <div><dt>Starts in</dt><dd><Countdown until={auction.startTime} clockOffset={clockOffset} /></dd></div>}
        {status === "LIVE" && <div><dt>Time left</dt><dd><Countdown until={auction.endTime} clockOffset={clockOffset} /></dd></div>}
      </dl>

      {status === "UPCOMING" && <p className="notice info">Bidding opens {when(auction.startTime)}.</p>}
      {status === "LIVE" && (isAuctioneer
        ? <EndAuction auctionId={auction.id} />
        : <BidForm auction={auction} userId={user?.id} offline={!!error}
            hasBid={bids.some((bid) => bid.bidder.id === user?.id)} />)}
      {status === "FINALIZING" && <p role="status" className="notice info">Bidding has ended. Working out the result…</p>}
      {status === "CLOSED" && <p role="status" className={won ? "notice good" : "notice info"}>
        {won ? "Congratulations, you won!" : leadingBidder ? `${leadingBidder.name} won this auction.` : "The auction ended without bids."}
      </p>}
      <small>{status === "CLOSED" || status === "FINALIZING" ? "Ended" : "Ends"} {when(auction.endTime)}</small>
    </section>

    <BidHistory bids={bids} bidCount={bidCount} userId={user?.id}
      hasOlder={hasOlder} onShowOlder={() => void showOlder()} />
  </main>;
}
