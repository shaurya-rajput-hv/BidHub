import { setTimeout as delay } from "node:timers/promises";
import { Client, type ClientConfig } from "pg";
import type {
  AuctionState,
  AuctionStateCopy,
  BidAnnouncement,
  ClosedAnnouncement,
  StatusAnnouncement,
} from "../../modules/auction/auction-state.js";

const LOAD_AUCTION = `
  SELECT
    a.status,
    a.end_time,
    a.version,
    a.leading_received_at,
    a.leading_bidder_number,
    a.bid_count,
    a.highest_bid,
    COALESCE(a.highest_bid + a.minimum_increment, a.starting_price) AS minimum_next_bid,
    u.id AS leader_id,
    u.name AS leader_name
  FROM auctions a
  LEFT JOIN users u ON u.id = a.leading_bidder_id
  WHERE a.id = $1`;

// Rows are numbered without gaps, so the count says which ones are new here.
const LOAD_SAVED_BIDS = `
  SELECT bid_id FROM bids WHERE auction_id = $1 AND bid_number > $2`;

export interface ControlConnectionOptions {
  config: ClientConfig;
  auctionId: string;
  state: AuctionStateCopy;
  onBid?: (bid: BidAnnouncement) => void;
  onStatus?: (news: StatusAnnouncement) => void;
  onClosed?: (news: ClosedAnnouncement) => void;
  onRead?: (state: AuctionState) => void; // the real row was read
  reloadEveryMs?: number;
  reconnectAfterMs?: number;
}

// One connection per server, separate from the bids. It keeps the server's copy
// of the auction up to date, and opens itself again when it breaks.
export function createControlConnection({
  config,
  auctionId,
  state,
  onBid,
  onStatus,
  onClosed,
  onRead,
  reloadEveryMs = 1_000,
  reconnectAfterMs = 500,
}: ControlConnectionOptions) {
  const stopping = new AbortController();
  let finished: Promise<void> = Promise.resolve();
  let connectedAt: number | null = null;
  let bidsLoaded = 0;

  async function loadAuction(client: Client) {
    const { rows } = await client.query(LOAD_AUCTION, [auctionId]);
    const row = rows[0];

    if (!row) throw new Error(`Auction ${auctionId} does not exist.`);

    // After the row, so that it contains every bid the row knows about.
    const saved = await client.query(LOAD_SAVED_BIDS, [auctionId, bidsLoaded]);
    bidsLoaded = Math.max(bidsLoaded, Number(row.bid_count));

    const fresh: AuctionState = {
      status: row.status,
      endTime: row.end_time,
      version: Number(row.version),
      bidCount: Number(row.bid_count),
      highestBid: row.highest_bid === null ? null : Number(row.highest_bid),
      minimumNextBid: Number(row.minimum_next_bid),
      leadingBidder: row.leader_id
        ? { id: row.leader_id, name: row.leader_name, number: row.leading_bidder_number }
        : null,
      leadingReceivedAt: row.leading_received_at,
    };

    state.replace(fresh, saved.rows.map((bid) => bid.bid_id));
    onRead?.(fresh);
  }

  function handleMessage(payload = "") {
    try {
      const message = JSON.parse(payload) as
        | BidAnnouncement
        | StatusAnnouncement
        | ClosedAnnouncement;

      if (message.auctionId !== auctionId) return;

      if (message.type === "bid") {
        state.applyBid(message);
        onBid?.(message);
      } else if (message.type === "status") {
        state.applyStatus(message);
        onStatus?.(message);
      } else if (message.type === "closed") {
        state.applyClosed(message);
        onClosed?.(message);
      }
    } catch (error) {
      console.error("Ignored an unreadable database message:", error);
    }
  }

  // Runs until the connection breaks, which makes it throw, or until stop().
  async function listen(onReady: () => void) {
    const client = new Client({
      ...config,
      connectionTimeoutMillis: 5_000,
      query_timeout: 3_000, // notices a database that has gone silent
    });
    const closed = new Promise<never>((_, reject) => {
      client.once("end", () => reject(new Error("The connection was closed.")));
    });

    closed.catch(() => {});
    client.on("error", () => {}); // "end" follows, and is handled above
    client.on("notification", (message) => handleMessage(message.payload));

    try {
      await client.connect();

      // Listen first and read second, so no bid is missed in between.
      await client.query("LISTEN auction_events");

      while (!stopping.signal.aborted) {
        // Again and again: a message may be lost, and so may the connection.
        await loadAuction(client);
        connectedAt ??= performance.now();
        onReady();

        await Promise.race([
          delay(reloadEveryMs, undefined, { signal: stopping.signal }),
          closed,
        ]);
      }
    } finally {
      state.clear();
      connectedAt = null;
      void client.end().catch(() => {});
    }
  }

  async function keepListening(onReady: () => void) {
    while (!stopping.signal.aborted) {
      try {
        await listen(onReady);
      } catch (error) {
        if (stopping.signal.aborted) return;

        console.error(
          "Control connection lost. Trying again:",
          error instanceof Error ? error.message : error
        );
        await delay(reconnectAfterMs);
      }
    }
  }

  return {
    // Resolves when the server knows the current price for the first time.
    start: () =>
      new Promise<void>((resolve) => {
        finished = keepListening(resolve);
      }),
    // How long this connection has been working without a break.
    connectedForMs: () =>
      connectedAt === null ? 0 : performance.now() - connectedAt,
    async stop() {
      stopping.abort();
      await finished;
    },
  };
}
