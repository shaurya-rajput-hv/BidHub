import { useState, type FormEvent } from "react";
import { useAuction } from "../hooks/useAuction";
import { useAuth } from "../hooks/useAuth";
import { apiRequest, ApiError } from "../services/api";
import { recoverBid, type BidOutcome } from "../lib/recover-bid";
import { getFreshAuction, placeBid } from "../services/auction.service";

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const money = (paise: number) => rupees.format(paise / 100);

// No answer at all, or a server error: the bid may still have been saved.
const isLostReply = (error: unknown) => !(error instanceof ApiError) || error.status >= 500;

function describe(reply: BidOutcome) {
  if (reply.status === "ACCEPTED") return `Accepted: your bid of ${money(reply.amount)} was recorded.`;
  if (reply.status === "OUTBID")
    return `You are not leading. The price is ${money(reply.currentPrice)}.`;
  if (reply.status === "UNKNOWN")
    return "We could not confirm your bid. Check the current price and the recent bids.";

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
  const { auction, bids, connected, error, hasOlder, showOlder } = useAuction();
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [accepted, setAccepted] = useState<number | null>(null); // my last accepted amount

  async function bid(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!auction || busy) return;
    const form = event.currentTarget;
    const amount = Math.round(Number(new FormData(form).get("amount")) * 100);
    const confirmSelfOutbid = auction.leadingBidder?.id === user?.id;
    if (confirmSelfOutbid && !window.confirm("You already lead. Raise your own bid?")) return;
    setBusy(true);
    setMessage("");
    setAccepted(null);
    try {
      const send = () => placeBid(amount, confirmSelfOutbid);
      const reply: BidOutcome = await send().catch((error) => {
        if (!isLostReply(error)) throw error;
        setMessage("Connection problem. Checking your bid…");
        return recoverBid({
          amount,
          userId: user?.id,
          readAuction: async () => (await getFreshAuction()).auction,
          sendAgain: send,
          isLostReply,
        });
      });
      setMessage(describe(reply));
      if (reply.status === "ACCEPTED") {
        setAccepted(reply.amount);
        form.reset();
      }
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : describe({ status: "UNKNOWN" }));
    } finally { setBusy(false); }
  }

  if (!auction) return <main role="status">{error || "Loading auction…"}</main>;
  const isAuctioneer = user?.role === "AUCTIONEER";
  const outbid = accepted !== null && auction.currentPrice > accepted &&
    auction.leadingBidder?.id !== user?.id;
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
    <small>{auction.status} · {error || (connected ? "Live updates" : "Updates every 2 seconds")}</small>
    <h1>{auction.title}</h1>
    <p>{auction.description}</p>
    <dl>
      <div><dt>Current price</dt><dd>{money(auction.currentPrice)}</dd></div>
      <div><dt>Leading bidder</dt><dd>{auction.leadingBidder?.name ?? "No bids yet"}</dd></div>
      <div><dt>Ends</dt><dd>{new Date(auction.endTime).toLocaleString()}</dd></div>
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
    <p role="status">{outbid ? `You were outbid. The price is now ${money(auction.currentPrice)}.` : message}</p>
    <section><h2>Recent bids</h2>
      {bids.length === 0 ? <p>No bids yet.</p> : <ul>
        {bids.map(b => <li className="row" key={b.bidNumber}>
          <span>{b.bidder.name}</span><strong>{money(b.amount)}</strong>
        </li>)}
      </ul>}
      {hasOlder && <button onClick={() => void showOlder()}>Show older bids</button>}
    </section>
  </main>;
}
