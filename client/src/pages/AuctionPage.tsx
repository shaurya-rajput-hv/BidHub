import { useEffect, useRef, useState, type FormEvent } from "react";
import { io } from "socket.io-client";
import { env } from "../lib/env";
import { useAuction } from "../hooks/useAuction";
import { useAuth } from "../hooks/useAuth";
import { apiRequest, ApiError } from "../services/api";

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const money = (paise: number) => rupees.format(paise / 100);

type Result = { requestId: string; status: "ACCEPTED" | "REJECTED"; rejectionReason?: string };
type BidInput = { amount: number; idempotencyKey: string; confirmSelfOutbid: boolean };
function submit(input: BidInput) {
  return apiRequest<{ request: { id: string; status: Result["status"] | "PENDING"; rejection_reason?: string } }>("/bids", {
    method: "POST", body: input,
  });
}

export default function AuctionPage() {
  const { auction, error } = useAuction();
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [attempt, setAttempt] = useState<BidInput | null>(null);
  const [pending, setPending] = useState<{ id: string; input: BidInput } | null>(null);
  const current = useRef<string | null>(null);
  const early = useRef(new Map<string, Result>());

  function finish(result: Result) {
    current.current = null;
    setPending(null);
    setMessage(result.status === "ACCEPTED" ? "Accepted — your bid was recorded." :
      "Rejected — " + (result.rejectionReason?.replaceAll("_", " ").toLowerCase() ?? "bid not accepted") + ".");
  }

  useEffect(() => {
    const socket = io(new URL(env.apiUrl || "/", location.href).origin, { transports: ["websocket"], withCredentials: true });
    socket.on("bid:result", (result: Result) => {
      if (current.current === result.requestId) finish(result);
      else if (current.current === "submitting") early.current.set(result.requestId, result);
    });
    return () => { socket.disconnect(); };
  }, []);

  useEffect(() => {
    if (!pending) return;
    // Recover a missed event by replaying only the acknowledged, identical request.
    let active = true;
    let timer: number;
    async function check() {
      if (!pending) return;
      try {
        const { request } = await submit(pending.input);
        if (active && current.current === request.id && request.status !== "PENDING") {
          finish({ requestId: request.id, status: request.status, rejectionReason: request.rejection_reason });
          return;
        }
      } catch { /* Retry after a temporary disconnect. */ }
      if (active) timer = window.setTimeout(check, 3000);
    }
    timer = window.setTimeout(check, 3000);
    return () => { active = false; clearTimeout(timer); };
  }, [pending]);

  async function bid(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!auction || busy) return;
    const form = event.currentTarget;
    const amount = Math.round(Number(new FormData(form).get("amount")) * 100);
    const confirmSelfOutbid = auction.leadingBidder?.id === user?.id;
    if (confirmSelfOutbid && !window.confirm("You already lead. Raise your own bid?")) return;
    const input = attempt?.amount === amount ? attempt : { amount, idempotencyKey: crypto.randomUUID(), confirmSelfOutbid };
    setAttempt(input);
    current.current = "submitting";
    early.current.clear();
    setBusy(true);
    setMessage("");
    try {
      const { request } = await submit(input);
      current.current = request.id;
      const arrived = early.current.get(request.id);
      if (arrived) finish(arrived);
      else if (request.status !== "PENDING") finish({ requestId: request.id, status: request.status, rejectionReason: request.rejection_reason });
      else {
        setPending({ id: request.id, input });
        setMessage("Pending — waiting for your bid result.");
      }
      setAttempt(null);
      form.reset();
    } catch (err) {
      current.current = null;
      setMessage(err instanceof ApiError ? err.message : "Could not confirm submission. Retry the same amount.");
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
    {auction.status === "FINALIZING" && <p role="status">Bidding ended. Resolving pending bids…</p>}
    {auction.status === "CLOSED" && <section><h2>Auction result</h2>
      <p>{auction.leadingBidder ? `Winner: ${auction.leadingBidder.name} · Final price: ${money(auction.currentPrice)}` : "No winning bid."}</p>
    </section>}
    {auction.status === "LIVE" && !isAuctioneer && <section>
      <form onSubmit={bid}>
        <label>Your bid (₹)<input name="amount" type="number" min={auction.minimumNextBid / 100} step="0.01" required /></label>
        <small>Minimum {money(auction.minimumNextBid)}</small>
        <button disabled={busy || !!pending || !!error}>{busy ? "Submitting…" : "Place bid"}</button>
      </form>
    </section>}
    <p role="status">{message}</p>
    <section><h2>Recent bids</h2>
      {auction.bidHistory.length === 0 ? <p>No bids yet.</p> : <ul>
        {auction.bidHistory.slice(0, 10).map(b => <li className="row" key={b.id}>
          <span>{b.bidder.name}</span><strong>{money(b.amount)}</strong>
        </li>)}
      </ul>}
    </section>
  </main>;
}
