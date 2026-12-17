export interface AuctionState {
  status: string;
  endTime: Date;
  bidCount: number; // also the number of the newest accepted bid
  highestBid: number | null; // paise
  minimumNextBid: number;
  leadingBidder: { id: string; name: string } | null;
}

// What PostgreSQL announces for every accepted bid. See judge-bid.ts.
export interface BidAnnouncement {
  type: "bid";
  auctionId: string;
  bidNumber: number;
  receivedAt: string;
  highestBid: number;
  minimumNextBid: number;
  leadingBidder: { id: string; name: string };
}

// What PostgreSQL announces when bidding starts or ends. See auction.repository.ts.
export interface StatusAnnouncement {
  type: "status";
  auctionId: string;
  status: "LIVE" | "FINALIZING";
  endTime: string; // earlier than planned if the auctioneer ended it
}

// What PostgreSQL announces, once, when the result is final.
export interface ClosedAnnouncement {
  type: "closed";
  auctionId: string;
  bidCount: number;
  finalPrice: number | null;
  winner: { id: string; name: string } | null;
}

// This server's copy of the auction. It can be a moment behind PostgreSQL, so
// it must never be used to accept a bid.
export function createAuctionState() {
  let state: AuctionState | null = null;

  return {
    // Null while the server does not know the current price.
    get: () => state,

    // The real row from the database.
    replace(fresh: AuctionState) {
      state = fresh;
    },

    // Announcements can be older than the row that was just read.
    applyBid(bid: BidAnnouncement) {
      if (!state || bid.bidNumber <= state.bidCount) return;

      state = {
        ...state,
        bidCount: bid.bidNumber,
        highestBid: bid.highestBid,
        minimumNextBid: bid.minimumNextBid,
        leadingBidder: bid.leadingBidder,
      };
    },

    applyStatus({ status, endTime }: StatusAnnouncement) {
      if (state) state = { ...state, status, endTime: new Date(endTime) };
    },

    applyClosed({ bidCount, finalPrice, winner }: ClosedAnnouncement) {
      if (!state) return;

      state = {
        ...state,
        status: "CLOSED",
        bidCount,
        highestBid: finalPrice,
        leadingBidder: winner,
      };
    },

    // An old price is worse than no price.
    clear() {
      state = null;
    },
  };
}

export type AuctionStateCopy = ReturnType<typeof createAuctionState>;
