import { useCallback, useEffect, useReducer, useState } from "react";
import { io } from "socket.io-client";
import { env } from "../lib/env";
import { applyNews, PAGE_SIZE } from "../lib/live-auction";
import { getAuction, getBids } from "../services/auction.service";
import type { AuctionClosed, AuctionStatus, AuctionUpdate } from "../types/auction.types";

const POLL_MS = 2_000;

// Load the auction once, then follow it over WebSocket. While the WebSocket is
// down, ask every 2 seconds instead.
export function useAuction() {
  const [{ auction, bids }, dispatch] = useReducer(applyNews, {
    auction: null,
    bids: [],
    shown: PAGE_SIZE,
  });
  const [connected, setConnected] = useState(false);
  const [clockOffset, setClockOffset] = useState(0); // server time minus ours
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const socket = io(new URL(env.apiUrl || "/", location.href).origin, {
      transports: ["websocket"],
      withCredentials: true,
    });
    let timer: number | undefined;
    let loading = false;
    let loadAgain = false;
    let newestBid: number | null = null; // null until the first load

    // One load at a time, so a slow answer cannot overtake a newer one.
    async function load() {
      if (loading) {
        loadAgain = true;
        return;
      }

      window.clearTimeout(timer);
      loading = true;
      loadAgain = false;

      try {
        const { auction } = await getAuction(signal);
        const offset = Date.parse(auction.serverTime) - Date.now();
        const { bids } = await getBids(auction.id, undefined, signal);
        if (signal.aborted) return;

        dispatch({ type: "loaded", auction, bids });
        setClockOffset(offset);
        newestBid = Math.max(newestBid ?? 0, bids[0]?.bidNumber ?? 0);
        setError("");
      } catch {
        if (signal.aborted) return;
        setError("Auction updates unavailable. Retrying…");
        loadAgain = false;
        timer = window.setTimeout(load, POLL_MS);
        return;
      } finally {
        loading = false;
      }

      if (loadAgain) void load();
      else if (!socket.connected) timer = window.setTimeout(load, POLL_MS);
    }

    socket.on("connect", () => {
      setConnected(true);
      void load(); // whatever happened before the connection was open
    });
    socket.on("disconnect", () => {
      if (signal.aborted) return;
      setConnected(false);
      void load();
    });
    socket.on("auction:update", (update: AuctionUpdate) => {
      const first = update.newBids[0]?.bidNumber ?? update.bidCount + 1;
      const missedBids =
        newestBid === null ||
        first > newestBid + 1 ||
        newestBid + update.newBids.length < update.bidCount;

      dispatch({ type: "update", update });
      if (missedBids) void load();
      else newestBid = Math.max(newestBid!, update.bidCount);
    });
    socket.on("auction:status", (news: { status: AuctionStatus; endTime: string }) => {
      dispatch({ type: "status", status: news.status, endTime: news.endTime });
    });
    socket.on("auction:closed", (result: AuctionClosed) => {
      dispatch({ type: "closed", result });
    });

    void load();

    return () => {
      controller.abort();
      window.clearTimeout(timer);
      socket.disconnect();
    };
  }, []);

  const oldest = bids.at(-1)?.bidNumber ?? 1;
  const auctionId = auction?.id;

  const showOlder = useCallback(async () => {
    if (!auctionId) return;

    try {
      const { bids } = await getBids(auctionId, oldest);
      dispatch({ type: "older", bids });
    } catch {
      setError("Could not load older bids. Try again.");
    }
  }, [auctionId, oldest]);

  return { auction, bids, clockOffset, connected, error, hasOlder: oldest > 1, showOlder };
}
