export interface Bidder {
  id: string;
  name: string;
  number: number; // from registering: 1, 2, 3...
}

export interface AuctionState {
  status: string;
  endTime: Date;
  version: number; // rises when the price or the leader changes
  bidCount: number; // also the number of the newest accepted bid
  highestBid: number | null; // paise
  minimumNextBid: number;
  leadingBidder: Bidder | null;
  leadingReceivedAt: Date | null;
}

// What PostgreSQL announces when a bid takes the lead. See judge_bid in the schema.
export interface BidAnnouncement {
  type: "bid";
  auctionId: string;
  version: number;
  bidCount: number;
  isNew: boolean; // false: an earlier copy of a saved bid changed who leads
  bidId: string;
  receivedAt: string;
  highestBid: number;
  minimumNextBid: number;
  leadingBidder: Bidder;
}

// What PostgreSQL announces when bidding starts or ends, or will end sooner. See
// auction.repository.ts.
export interface StatusAnnouncement {
  type: "status";
  auctionId: string;
  status: "LIVE" | "FINALIZING";
  endTime: string;
}

// What PostgreSQL announces, once, when the result is final.
export interface ClosedAnnouncement {
  type: "closed";
  auctionId: string;
  status: "CLOSED" | "VOID"; // VOID: nobody can prove who won
  finalPrice: number | null;
  winner: Bidder | null;
}

// This server's copy of the auction. It can be a moment behind PostgreSQL, so
// it must never be used to accept a bid.
export function createAuctionState() {
  let state: AuctionState | null = null;
  const savedBids = new Set<string>();

  return {
    // Null while the server does not know the current price.
    get: () => state,

    // Has this bid been saved? Then a copy of it is not "too low", even if the
    // price is higher now.
    isSaved: (bidId: string) => savedBids.has(bidId),

    // The real row from the database, and bids that this copy may have missed.
    replace(fresh: AuctionState, saved: string[]) {
      for (const bidId of saved) savedBids.add(bidId);
      // News of a newer bid can overtake the reading of the row.
      if (!state || fresh.version >= state.version) state = fresh;
    },

    // Announcements can be older than the row that was just read.
    applyBid(bid: BidAnnouncement) {
      savedBids.add(bid.bidId);
      if (!state || bid.version <= state.version) return;

      state = {
        ...state,
        version: bid.version,
        bidCount: bid.bidCount,
        highestBid: bid.highestBid,
        minimumNextBid: bid.minimumNextBid,
        leadingBidder: bid.leadingBidder,
        leadingReceivedAt: new Date(bid.receivedAt),
      };
    },

    applyStatus({ status, endTime }: StatusAnnouncement) {
      if (state) state = { ...state, status, endTime: new Date(endTime) };
    },

    applyClosed({ status }: ClosedAnnouncement) {
      if (state) state = { ...state, status };
    },

    // An old price is worse than no price.
    clear() {
      state = null;
    },
  };
}

export type AuctionStateCopy = ReturnType<typeof createAuctionState>;
