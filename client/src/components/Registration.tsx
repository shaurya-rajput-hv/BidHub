import { useState } from "react";
import { ApiError } from "../services/api";
import { register } from "../services/auction.service";

interface RegistrationProps {
  auctionId: string;
  onRegistered: (bidderNumber: number) => void;
}

// Like entering an auction hall: the first one gets number 1.
export function Registration({ auctionId, onRegistered }: RegistrationProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function enter() {
    setBusy(true);
    setError("");
    try {
      onRegistered((await register(auctionId)).bidderNumber);
    } catch (err) {
      setError(err instanceof ApiError && err.status < 500
        ? err.message
        : "Could not register. Try again.");
    } finally { setBusy(false); }
  }

  return <>
    <p>Register to get your bidder number. You need it to bid.</p>
    <button className="wide" disabled={busy} onClick={() => void enter()}>
      {busy ? "Registering…" : "Register for this auction"}
    </button>
    {error && <p role="alert" className="notice bad">{error}</p>}
  </>;
}
