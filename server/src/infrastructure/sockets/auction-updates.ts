import type {
  AuctionState,
  BidAnnouncement,
  Bidder,
} from "../../modules/auction/auction-state.js";

// What every viewer receives. The names match GET /auction.
export interface AuctionUpdate {
  currentPrice: number;
  minimumNextBid: number;
  leadingBidder: Bidder | null;
  version: number;
  bidCount: number;
  newBids: {
    bidNumber: number;
    amount: number;
    bidder: Bidder;
    receivedAt: string;
  }[];
}

// Collect the bids of a short moment and send them as one update. Sending is
// the expensive part, because it repeats for every viewer.
export function createAuctionUpdates(
  send: (update: AuctionUpdate) => void,
  waitMs = 100
) {
  let latest: Omit<AuctionUpdate, "newBids"> | null = null;
  let newBids: AuctionUpdate["newBids"] = [];
  let lastListed = 0;
  let timer: NodeJS.Timeout | null = null;

  function sendSoon() {
    timer ??= setTimeout(() => {
      timer = null;
      send({ ...latest!, newBids });
      newBids = [];
    }, waitMs);
  }

  return {
    // PostgreSQL announced a new leader.
    addBid(bid: BidAnnouncement) {
      if (bid.isNew && bid.bidCount > lastListed) {
        lastListed = bid.bidCount;
        newBids.push({
          bidNumber: bid.bidCount,
          amount: bid.highestBid,
          bidder: bid.leadingBidder,
          receivedAt: bid.receivedAt,
        });
      }

      if (!latest || bid.version > latest.version) {
        latest = {
          currentPrice: bid.highestBid,
          minimumNextBid: bid.minimumNextBid,
          leadingBidder: bid.leadingBidder,
          version: bid.version,
          bidCount: bid.bidCount,
        };
      }

      sendSoon();
    },

    // The real row was read. If it is ahead, an announcement was missed. Viewers
    // get the new price, and bidCount shows them that a bid is missing.
    catchUp(state: AuctionState) {
      const isFirst = latest === null;

      if (latest && state.version <= latest.version) return;

      latest = {
        currentPrice: state.highestBid ?? state.minimumNextBid,
        minimumNextBid: state.minimumNextBid,
        leadingBidder: state.leadingBidder,
        version: state.version,
        bidCount: state.bidCount,
      };

      if (isFirst) lastListed = Math.max(lastListed, state.bidCount);
      else sendSoon();
    },
  };
}
