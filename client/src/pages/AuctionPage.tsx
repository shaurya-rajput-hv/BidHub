import { useState, type FormEvent } from "react";
import { useAuction } from "../hooks/useAuction";
import { useAuth } from "../hooks/useAuth";
import { apiRequest, ApiError } from "../services/api";
import { placeBid } from "../services/auction.service";
import type { BidReply } from "../types/auction.types";

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const money = (paise: number) => rupees.format(paise / 100);

function describe(reply: BidReply) {
  if (reply.status === "ACCEPTED") return `Accepted: your bid of ${money(reply.amount)} was recorded.`;

  switch (reply.reason) {
    case "BID_TOO_LOW":
      return reply.minimumNextBid === undefined
        ? "Not placed: your bid is too low."
        : `Not placed: your bid is too low. The minimum is now ${money(reply.minimumNextBid)}.`;
    case "HIGHER_BID_WAITING":
      return "Not placed: higher bids are already ahead of yours.";
    case "SELF_OUTBID_CONFIRMATION_REQUIRED":
      return "Not placed: you already lead. Place the bid again to raise your own bid.";
    case "TOO_EARLY":
      return "Not placed: bidding has not started yet.";
    case "TOO_LATE":
    case "AUCTION_CLOSED":
      return "Not placed: bidding has ended.";
  }
}

export default function AuctionPage() {
  const { auction, error } = useAuction();
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function bid(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!auction || busy) return;
    const form = event.currentTarget;
    const amount = Math.round(Number(new FormData(form).get("amount")) * 100);
    const confirmSelfOutbid = auction.leadingBidder?.id === user?.id;
    if (confirmSelfOutbid && !window.confirm("You already lead. Raise your own bid?")) return;
    setBusy(true);
    setMessage("");
    try {
      const reply = await placeBid(amount, confirmSelfOutbid);
      setMessage(describe(reply));
      if (reply.status === "ACCEPTED") form.reset();
    } catch (err) {
      // After a server error or a lost reply, the bid may still have been saved.
      setMessage(err instanceof ApiError && err.status < 500 ? err.message :
        "We could not confirm your bid. Check the current price before you try again.");
    } finally { setBusy(false); }
  }

  if (!auction) return <main role="status">{error || "Loading auction…"}</main>;
  const isAuctioneer = user?.email === "auctioneer@bidhub.test";
  async function endAuction(id: string) {
    if (!window.confirm("End bidding now and finalize the winner?")) return;
    setBusy(true);
    try {
      const reply = await apiRequest<{ message: string }>(`/auction/${id}/end`, { method: "POST" });
      setMessage(reply.message);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Could not confirm closure. Check the auction status.");
    } finally { setBusy(false); }
  }
  return <main>
    <small>{auction.status} · {error || "Updates every 2 seconds"}</small>
    <h1>{auction.title}</h1>
    <p>{auction.description}</p>
    <dl>
      <div><dt>Current price</dt><dd>{money(auction.currentPrice)}</dd></div>
      <div><dt>Leading bidder</dt><dd>{auction.leadingBidder?.name ?? "No bids yet"}</dd></div>
      <div><dt>Ends</dt><dd>{new Date(auction.countdown.endTime).toLocaleString()}</dd></div>
    </dl>
    {auction.status === "LIVE" && isAuctioneer && <button disabled={busy} onClick={() => void endAuction(auction.id)}>End auction</button>}
    {auction.status === "FINALIZING" && <p role="status">Bidding ended. Working out the result…</p>}
    {auction.status === "CLOSED" && <section><h2>Auction result</h2>
      <p>{auction.leadingBidder ? `Winner: ${auction.leadingBidder.name} · Final price: ${money(auction.currentPrice)}` : "No winning bid."}</p>
    </section>}
    {auction.status === "LIVE" && !isAuctioneer && <section>
      <form onSubmit={bid}>
        <label>Your bid (₹)<input name="amount" type="number" min={auction.minimumNextBid / 100} step="0.01" required /></label>
        <small>Minimum {money(auction.minimumNextBid)}</small>
        <button disabled={busy || !!error}>{busy ? "Placing bid…" : "Place bid"}</button>
      </form>
    </section>}
    <p role="status">{message}</p>
    <section><h2>Recent bids</h2>
      {auction.bidHistory.length === 0 ? <p>No bids yet.</p> : <ul>
        {auction.bidHistory.slice(0, 10).map(b => <li className="row" key={b.bidNumber}>
          <span>{b.bidder.name}</span><strong>{money(b.amount)}</strong>
        </li>)}
      </ul>}
    </section>
  </main>;
}
