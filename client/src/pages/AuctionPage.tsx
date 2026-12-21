import { BidForm } from "../components/BidForm";
import { BidHistory } from "../components/BidHistory";
import { Countdown } from "../components/Countdown";
import { EndAuction } from "../components/EndAuction";
import { WinnerRules } from "../components/WinnerRules";
import { useAuction } from "../hooks/useAuction";
import { useAuth } from "../hooks/useAuth";
import { explainLostTie } from "../lib/lost-tie";
import { money } from "../lib/money";
import type { AuctionStatus } from "../types/auction.types";

const STATUS: Record<AuctionStatus, string> = {
  UPCOMING: "Starts soon",
  LIVE: "Live",
  FINALIZING: "Processing bids",
  CLOSED: "Ended",
  VOID: "No result",
};

const PRICE_LABEL: Record<AuctionStatus, string> = {
  UPCOMING: "Starting price",
  LIVE: "Current price",
  FINALIZING: "Highest bid",
  CLOSED: "Final price",
  VOID: "Last price",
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
  const isOver = status === "CLOSED" || status === "VOID";
  const noBids = bidCount === 0;
  const lostTie = status === "CLOSED" && leadingBidder && user
    ? explainLostTie(bids, leadingBidder, auction.currentPrice, user.id) : null;
  const finalizing = status === "FINALIZING"; // the leader can still change

  return <main className="auction">
    <div className="about">
      <h1>{auction.title}</h1>
      {auction.description && <p>{auction.description}</p>}
      {auction.imageUrl && <div className="photo"><img src={auction.imageUrl} alt={auction.title} /></div>}
      {/* The licence of the demo photo asks for this. */}
      {auction.imageUrl === "/vintage-watch.jpg" && <p className="credit">
        Photograph: <a href="https://commons.wikimedia.org/wiki/File:Longines_4_Grand_Prix_pocket_watch_-_clockwork_visible_-_enhanced_resolution_DSF3402-PSMS.jpg">Franz van Duns</a>, <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>, cropped.
      </p>}
    </div>

    <section className="card panel" aria-label="Bidding">
      {finalizing ? <div role="status" className="processing">
        <span className="spinner" aria-hidden="true" />
        <h2>Bidding has ended</h2>
        <p>We are processing all bids that arrived on time. Please wait for the result.</p>
      </div> : <div className={`facts ${status.toLowerCase()}`}>
        <div className="row">
          <span className="status">{STATUS[status]}</span>
          {!isOver && <small>{error || (connected ? "Updates live" : "Reconnecting. Updates every 2 seconds.")}</small>}
        </div>
        <small>{noBids && status === "LIVE" ? "Starting price" : PRICE_LABEL[status]}</small>
        {/* A new key restarts the highlight when the price changes. */}
        <p className="price" key={auction.currentPrice}>{money(auction.currentPrice)}</p>
      <dl>
        {status === "UPCOMING" && <div><dt>Starts in</dt><dd><Countdown until={auction.startTime} clockOffset={clockOffset} /></dd></div>}
        {status === "LIVE" && <div><dt>Time left</dt><dd><Countdown until={auction.endTime} clockOffset={clockOffset} /></dd></div>}
        <div><dt>{status === "CLOSED" ? "Winner" : "Highest bidder"}</dt>
          <dd>{leadingBidder ? `#${leadingBidder.number} ${leadingBidder.name}${leadingBidder.id === user?.id ? " (you)" : ""}` : "None yet"}</dd></div>
      </dl>
      </div>}

      <div className="actions">
      {status === "UPCOMING" && <p className="notice info">Bidding opens {when(auction.startTime)}.</p>}
      {isAuctioneer && status === "LIVE" && <EndAuction auctionId={auction.id} />}
      <WinnerRules />
      {user && !isAuctioneer && <BidForm auction={auction} userId={user.id} offline={!!error}
        hasBid={bids.some((bid) => bid.bidder.id === user.id)} />}
      {status === "CLOSED" && <p role="status" className={won ? "notice good" : "notice info"}>
        {won ? "Congratulations, you won!" : lostTie ? lostTie : leadingBidder ? `${leadingBidder.name} won this auction.` : "The auction ended without bids."}
      </p>}
      {status === "VOID" && <p role="status" className="notice warn">
        We could not confirm a fair result, so nobody has won.
      </p>}
      <small>{isOver || finalizing ? "Ended" : "Ends"} {when(auction.endTime)}</small>
      </div>
    </section>

    {!finalizing && <BidHistory bids={bids} bidCount={bidCount} userId={user?.id}
      hasOlder={hasOlder} onShowOlder={() => void showOlder()} />}
  </main>;
}
