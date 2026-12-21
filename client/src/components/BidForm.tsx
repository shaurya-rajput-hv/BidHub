import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { money, rupeesForInput } from "../lib/money";
import {
  findPendingBid,
  forgetBid,
  rememberBid,
  settleBid,
  type PendingBid,
} from "../lib/pending-bid";
import { ApiError } from "../services/api";
import { getRegistration, placeBid } from "../services/auction.service";
import type { Auction, BidReply } from "../types/auction.types";
import { ConfirmDialog } from "./ConfirmDialog";
import { Registration } from "./Registration";

interface BidFormProps {
  auction: Auction;
  userId: string;
  hasBid: boolean; // this user has a bid in the visible history
  offline: boolean;
}

interface Result {
  tone: "good" | "bad" | "info";
  text: string;
  amount?: number; // only for an accepted bid
}

// The server has read the bid and will never accept it like this. After 401 the
// bid is remembered, and checked again once the user has logged in.
const isFinalError = (error: unknown) =>
  error instanceof ApiError && error.status < 500 && error.status !== 429;

const TIE_RULE = "For equal bids, the earlier one leads, then the lower bidder number.";

function describe(reply: BidReply, amount: number): string {
  if (reply.status === "ACCEPTED") return `Your bid of ${money(amount)} is placed.`;

  switch (reply.reason) {
    case "BID_TOO_LOW":
      if (reply.highestBid === amount) {
        return `Not placed: another bid of ${money(amount)} is ahead. ${TIE_RULE}`;
      }
      return reply.minimumNextBid === undefined
        ? "Not placed: your bid is too low."
        : `Not placed: your bid is too low. The minimum is now ${money(reply.minimumNextBid)}.`;
    case "NOT_ON_STEP":
      return "Not placed: this amount is between two steps.";
    case "NOT_REGISTERED":
      return "Not placed: register for this auction first.";
    case "BID_ID_REUSED":
      return "Not placed: something went wrong. Place the bid again.";
    case "TOO_EARLY":
      return "Not placed: bidding has not started yet.";
    case "TOO_LATE":
      return `Sorry, we could not place your bid of ${money(amount)}. It reached us after the auction ended.`;
    case "AUCTION_CLOSED":
      return `Sorry, we could not place your bid of ${money(amount)}. The auction is over.`;
  }
}

// Everything a bidder can do. It stays on the page after the end, because the
// answer to the last bid may come later.
export function BidForm({ auction, userId, hasBid, offline }: BidFormProps) {
  const [value, setValue] = useState(""); // in rupees, as typed
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [bidderNumber, setBidderNumber] = useState<number | null | undefined>(); // undefined: not known yet
  const leaving = useRef<AbortController>(null);

  const { id: auctionId, status, minimumNextBid, minimumIncrement, startingPrice, currentPrice } = auction;
  const isLive = status === "LIVE";
  const leading = auction.leadingBidder?.id === userId;
  const acceptedButOutbid =
    result?.amount !== undefined && currentPrice >= result.amount && !leading;
  const outbid = !leading && (hasBid || acceptedButOutbid);
  // An accepted bid needs its own message only until the new price arrives.
  // While the result is being decided, nobody is told who leads.
  const showResult = result &&
    (result.amount === undefined || status === "FINALIZING" || (!leading && !outbid));

  const amount = Math.round(Number(value) * 100);
  const tooLow = value !== "" && amount < minimumNextBid;
  const offStep = value !== "" && !tooLow && (amount - startingPrice) % minimumIncrement !== 0;
  // The steps closest to ₹0, ₹100 and ₹500 above the minimum.
  const quickAmounts = [...new Set([0, 10_000, 50_000].map(
    (extra) => minimumNextBid + Math.ceil(extra / minimumIncrement) * minimumIncrement,
  ))];

  const settle = useCallback(async (bid: PendingBid, alreadySent: boolean) => {
    const { signal } = (leaving.current ??= new AbortController());
    setBusy(true);
    setResult(null);
    try {
      const reply = await settleBid({
        bid,
        alreadySent,
        send: placeBid,
        isFinalError,
        onUnknown: () => {
          if (!signal.aborted) setResult({ tone: "info", text: `Checking your bid of ${money(bid.amount)}…` });
        },
        signal,
      });
      if (!reply || signal.aborted) return;

      const accepted = reply.status === "ACCEPTED";
      forgetBid();
      setResult({
        tone: accepted ? "good" : "bad",
        text: describe(reply, bid.amount),
        amount: accepted ? bid.amount : undefined,
      });
      if (accepted) setValue("");
    } catch (err) {
      if (signal.aborted) return;
      const loggedOut = err instanceof ApiError && err.status === 401;
      if (!loggedOut) forgetBid();
      setResult({
        tone: "bad",
        text: loggedOut
          ? "You are logged out. Log in again in this tab to check your bid."
          : err instanceof ApiError ? err.message : "Something went wrong.",
      });
    }
    setBusy(false);
  }, []);

  // Go on with a bid that had no answer before a refresh.
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    const pending = findPendingBid(auctionId, userId);
    // Not in the effect itself, which must not change the page while it renders.
    if (pending) queueMicrotask(() => {
      if (!controller.signal.aborted) void settle(pending, true);
    });
    return () => controller.abort();
  }, [auctionId, userId, settle]);

  // Which number do I have? Ask until there is an answer.
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function load() {
      try {
        const { bidderNumber } = await getRegistration(auctionId, controller.signal);
        if (!controller.signal.aborted) setBidderNumber(bidderNumber);
      } catch {
        if (!controller.signal.aborted) timer = window.setTimeout(load, 2_000);
      }
    }
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [auctionId, userId]);

  function send(paise: number) {
    setConfirming(null);
    // Made here, once, before anything is sent. Only this page can still know it
    // when an answer is lost.
    const bid = { bidId: crypto.randomUUID(), auctionId, userId, amount: paise };
    rememberBid(bid);
    void settle(bid, false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || tooLow || offStep) return;
    if (leading) setConfirming(amount);
    else send(amount);
  }

  return <>
    <div role="status" className="notices">
      {bidderNumber && <p>You are bidder <strong>#{bidderNumber}</strong>.</p>}
      {leading && isLive && <p className="notice good">You are leading with {money(currentPrice)}. The final winner will be declared after the auction ends.</p>}
      {outbid && isLive && <p className="notice warn">
        {acceptedButOutbid && currentPrice === result?.amount && `Another bid of the same amount is ahead. ${TIE_RULE} `}
        You were outbid. Bid {money(minimumNextBid)} or more to lead.
      </p>}
      {showResult && <p className={`notice ${result.tone}`}>{result.text}</p>}
    </div>

    {bidderNumber === null && (isLive || status === "UPCOMING") &&
      <Registration auctionId={auctionId} onRegistered={setBidderNumber} />}

    {bidderNumber && isLive && <form onSubmit={submit}>
      <label htmlFor="amount">Your bid</label>
      <div className="amount">
        <span aria-hidden="true">₹</span>
        <input id="amount" name="amount" type="number" inputMode="decimal" step="0.01" required
          min={minimumNextBid / 100} placeholder={rupeesForInput(minimumNextBid)}
          value={value} onChange={(event) => setValue(event.target.value)}
          aria-describedby="minimum" aria-invalid={tooLow || offStep} />
      </div>
      <small id="minimum" className={tooLow || offStep ? "low" : undefined}>
        Minimum {money(minimumNextBid)}, in steps of {money(minimumIncrement)}
      </small>
      <div className="quick" role="group" aria-label="Fill in an amount">
        {quickAmounts.map((paise) =>
          <button type="button" className="secondary" key={paise} disabled={busy}
            onClick={() => setValue(rupeesForInput(paise))}>{money(paise)}</button>)}
      </div>
      <button className="wide" disabled={busy || offline || tooLow || offStep}>
        {busy ? "Placing bid…" : leading ? "Raise your bid" : "Place bid"}
      </button>
    </form>}

    {confirming !== null && isLive && <ConfirmDialog
      title="Raise your own bid?"
      text={`You already have the highest bid at ${money(currentPrice)}. This raises it to ${money(confirming)}.`}
      confirmLabel={`Bid ${money(confirming)}`}
      onConfirm={() => send(confirming)}
      onCancel={() => setConfirming(null)}
    />}
  </>;
}
