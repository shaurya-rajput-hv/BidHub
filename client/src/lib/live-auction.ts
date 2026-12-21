import type {
  Auction,
  AuctionBid,
  AuctionClosed,
  AuctionStatus,
  AuctionUpdate,
} from "../types/auction.types";

export const PAGE_SIZE = 10;

export interface LiveAuction {
  auction: Auction | null;
  bids: AuctionBid[]; // newest first, without gaps
  shown: number; // how many bids the list may show
}

export type LiveAuctionNews =
  | { type: "loaded"; auction: Auction; bids: AuctionBid[] }
  | { type: "older"; bids: AuctionBid[] }
  | { type: "update"; update: AuctionUpdate }
  | { type: "status"; status: AuctionStatus; endTime: string }
  | { type: "closed"; result: AuctionClosed };

const ORDER: AuctionStatus[] = ["UPCOMING", "LIVE", "FINALIZING", "CLOSED", "VOID"];

const isBefore = (a: AuctionStatus, b: AuctionStatus) =>
  ORDER.indexOf(a) < ORDER.indexOf(b);

// Join two lists of bids. A gap means that bids were missed, so everything
// below it is dropped. It can be loaded again.
export function mergeBids(current: AuctionBid[], incoming: AuctionBid[]) {
  const byNumber = new Map(
    [...current, ...incoming].map((bid) => [bid.bidNumber, bid]),
  );
  const sorted = [...byNumber.values()].sort((a, b) => b.bidNumber - a.bidNumber);
  const gap = sorted.findIndex(
    (bid, i) => i > 0 && bid.bidNumber !== sorted[i - 1].bidNumber - 1,
  );

  return gap === -1 ? sorted : sorted.slice(0, gap);
}

// News can arrive twice or in the wrong order. A higher version is always newer, and the status only moves forward.
export function applyNews(state: LiveAuction, news: LiveAuctionNews): LiveAuction {
  if (news.type === "older") {
    const shown = state.shown + PAGE_SIZE;
    return { ...state, shown, bids: mergeBids(state.bids, news.bids).slice(0, shown) };
  }

  if (news.type === "loaded") {
    const { auction: known } = state;
    const fresh = news.auction;
    const bids = mergeBids(state.bids, news.bids).slice(0, state.shown);

    if (!known) return { ...state, auction: fresh, bids };

    const prices = fresh.version >= known.version ? fresh : known;
    const { status, endTime } = isBefore(fresh.status, known.status) ? known : fresh;
    return { ...state, auction: { ...prices, status, endTime }, bids };
  }

  const { auction } = state;
  if (!auction) return state;

  if (news.type === "update") {
    const { newBids, ...prices } = news.update;
    return {
      ...state,
      auction: prices.version >= auction.version ? { ...auction, ...prices } : auction,
      bids: mergeBids(state.bids, newBids).slice(0, state.shown),
    };
  }

  if (news.type === "status") {
    if (isBefore(news.status, auction.status)) return state;
    return { ...state, auction: { ...auction, status: news.status, endTime: news.endTime } };
  }

  return {
    ...state,
    auction: {
      ...auction,
      status: news.result.status,
      leadingBidder: news.result.winner,
      currentPrice: news.result.finalPrice ?? auction.currentPrice,
    },
  };
}
