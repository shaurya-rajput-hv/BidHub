import { useEffect, useState } from "react";
import { getAuction } from "../services/auction.service";
import type { Auction } from "../types/auction.types";

// Poll after each request finishes so slow responses cannot overtake newer ones.
export function useAuction() {
  const [auction, setAuction] = useState<Auction | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        const result = await getAuction(controller.signal);
        if (!controller.signal.aborted) {
          setAuction(result.auction);
          setError("");
        }
      } catch {
        if (!controller.signal.aborted) setError("Auction updates unavailable. Retrying…");
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 2000);
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, []);
  return { auction, error };
}
