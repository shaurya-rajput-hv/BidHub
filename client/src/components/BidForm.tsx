import { useState, type FormEvent } from "react";
import { money, rupeesForInput } from "../lib/money";
import { recoverBid, type BidOutcome } from "../lib/recover-bid";
import { ApiError } from "../services/api";
import { getFreshAuction, placeBid } from "../services/auction.service";
import type { Auction } from "../types/auction.types";
import { ConfirmDialog } from "./ConfirmDialog";

interface BidFormProps {
  auction: Auction;
  userId: string | undefined;
  hasBid: boolean; // this user has a bid in the visible history
  offline: boolean;
}

interface Result {
  tone: "good" | "bad" | "info";
  text: string;
  amount?: number; // only for an accepted bid
}

// No answer at all, or a server error: the bid may still have been saved.
const isLostReply = (error: unknown) => !(error instanceof ApiError) || error.status >= 500;

function describe(reply: BidOutcome): string {
  if (reply.status === "ACCEPTED") return `Your bid of ${money(reply.amount)} is placed.`;
  if (reply.status === "OUTBID")
    return `You are not leading. The price is ${money(reply.currentPrice)}.`;
  if (reply.status === "UNKNOWN")
    return "We could not confirm your bid. Check the current price and the bid history.";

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

export function BidForm({ auction, userId, hasBid, offline }: BidFormProps) {
  const [value, setValue] = useState(""); // in rupees, as typed
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const { minimumNextBid, currentPrice } = auction;
  const leading = auction.leadingBidder?.id === userId;
  const acceptedButOutbid =
    result?.amount !== undefined && currentPrice > result.amount && !leading;
  const outbid = !leading && (hasBid || acceptedButOutbid);
  // An accepted bid needs its own message only until the new price arrives.
  const showResult = result && (result.amount === undefined || (!leading && !outbid));
  const tooLow = value !== "" && Math.round(Number(value) * 100) < minimumNextBid;

  async function send(amount: number, confirmSelfOutbid: boolean) {
    setConfirming(null);
    setBusy(true);
    setResult(null);
    try {
      const sendBid = () => placeBid(amount, confirmSelfOutbid);
      const reply: BidOutcome = await sendBid().catch((error) => {
        if (!isLostReply(error)) throw error;
        setResult({ tone: "info", text: "Connection problem. Checking your bid…" });
        return recoverBid({
          amount,
          userId,
          readAuction: async () => (await getFreshAuction()).auction,
          sendAgain: sendBid,
          isLostReply,
        });
      });
      const accepted = reply.status === "ACCEPTED";
      setResult({
        tone: accepted ? "good" : "bad",
        text: describe(reply),
        amount: accepted ? reply.amount : undefined,
      });
      if (accepted) setValue("");
    } catch (err) {
      setResult({
        tone: "bad",
        text: err instanceof ApiError ? err.message : describe({ status: "UNKNOWN" }),
      });
    } finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const amount = Math.round(Number(value) * 100);
    if (leading) setConfirming(amount);
    else void send(amount, false);
  }

  return <>
    <div role="status" className="notices">
      {leading && <p className="notice good">You have the highest bid: {money(currentPrice)}.</p>}
      {outbid && <p className="notice warn">You were outbid. Bid {money(minimumNextBid)} or more to lead.</p>}
      {showResult && <p className={`notice ${result.tone}`}>{result.text}</p>}
    </div>
    <form onSubmit={submit}>
      <label htmlFor="amount">Your bid</label>
      <div className="amount">
        <span aria-hidden="true">₹</span>
        <input id="amount" name="amount" type="number" inputMode="decimal" step="0.01" required
          min={minimumNextBid / 100} placeholder={rupeesForInput(minimumNextBid)}
          value={value} onChange={(event) => setValue(event.target.value)}
          aria-describedby="minimum" />
      </div>
      <small id="minimum" className={tooLow ? "low" : undefined}>Minimum {money(minimumNextBid)}</small>
      <div className="quick" role="group" aria-label="Fill in an amount">
        {[0, 10_000, 50_000].map((extra) => {
          const paise = minimumNextBid + extra;
          return <button type="button" className="secondary" key={extra} disabled={busy}
            onClick={() => setValue(rupeesForInput(paise))}>{money(paise)}</button>;
        })}
      </div>
      <button className="wide" disabled={busy || offline}>
        {busy ? "Placing bid…" : leading ? "Raise your bid" : "Place bid"}
      </button>
    </form>
    {confirming !== null && <ConfirmDialog
      title="Raise your own bid?"
      text={`You already have the highest bid at ${money(currentPrice)}. This raises it to ${money(confirming)}.`}
      confirmLabel={`Bid ${money(confirming)}`}
      onConfirm={() => void send(confirming, true)}
      onCancel={() => setConfirming(null)}
    />}
  </>;
}
