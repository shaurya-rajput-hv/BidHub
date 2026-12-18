import { Outlet } from "react-router-dom";
import { useState } from "react";
import { useAuth } from "../../hooks/useAuth";

export default function AppLayout() {
  const { user, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function signOut() {
    setBusy(true);
    setError("");
    try { await logout(); }
    catch { setError("Could not sign out. Try again."); }
    finally { setBusy(false); }
  }
  return <>
    <header><div className="bar"><strong className="brand">BidHub</strong><div className="row">
      <span>{user?.name ?? "Bidder"}</span>
      <button className="secondary" onClick={signOut} disabled={busy}>{busy ? "Signing out…" : "Sign out"}</button>
    </div></div>{error && <p role="alert">{error}</p>}</header>
    <Outlet />
  </>;
}
