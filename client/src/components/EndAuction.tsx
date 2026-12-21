import { useState } from "react";
import { apiRequest, ApiError } from "../services/api";
import { ConfirmDialog } from "./ConfirmDialog";

// Only the auctioneer sees this. The server checks the role as well.
export function EndAuction({ auctionId }: { auctionId: string }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");

  async function end() {
    setConfirming(false);
    setBusy(true);
    setError("");
    try {
      await apiRequest(`/auction/${auctionId}/end`, { method: "POST" });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not confirm. Check the auction status.");
    } finally { setBusy(false); }
  }

  return <>
    <button className="danger wide" disabled={busy} onClick={() => setConfirming(true)}>
      {busy ? "Ending…" : "End auction"}
    </button>
    {error && <p role="alert" className="notice bad">{error}</p>}
    {confirming && <ConfirmDialog
      danger
      title="End the auction early?"
      text="Bidding stops for everyone in 10 seconds, and the highest bid wins. This cannot be undone."
      confirmLabel="End auction"
      onConfirm={() => void end()}
      onCancel={() => setConfirming(false)}
    />}
  </>;
}
