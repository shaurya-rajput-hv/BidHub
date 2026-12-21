import type { AuctionState, AuctionStateCopy } from "./auction-state.js";
import { findAuction } from "./auction.repository.js";

type AuctionRow = NonNullable<Awaited<ReturnType<typeof findAuction>>>;

function readState(row: AuctionRow): AuctionState {
  const highestBid = row.highest_bid === null ? null : Number(row.highest_bid);

  return {
    status: row.status,
    endTime: row.end_time,
    version: Number(row.version),
    bidCount: Number(row.bid_count),
    highestBid,
    minimumNextBid:
      highestBid === null
        ? Number(row.starting_price)
        : highestBid + Number(row.minimum_increment),
    leadingBidder: row.leading_bidder_id
      ? {
          id: row.leading_bidder_id,
          name: row.leading_bidder_name,
          number: row.leading_bidder_number,
        }
      : null,
    leadingReceivedAt: row.leading_received_at,
  };
}

// The auction as the page sees it. Title and description never change, so they
// come from the row that was read at the start.
export function createAuctionView(row: AuctionRow, state: AuctionStateCopy) {
  // `fresh` skips the copy in memory. A browser that lost the reply to its bid
  // needs the truth, and the copy can be slightly behind.
  return async function getAuctionView({ fresh = false } = {}) {
    let current = fresh ? null : state.get();

    // Without a known price, for example while reconnecting, ask PostgreSQL.
    if (!current) current = readState((await findAuction(row.id)) ?? row);

    return {
      id: row.id as string,
      title: row.title as string,
      description: row.description as string | null,
      imageUrl: row.image_url as string | null,
      status: current.status,
      startTime: row.start_time as Date,
      endTime: current.endTime,
      serverTime: new Date(), // for the countdown on the page
      startingPrice: Number(row.starting_price),
      minimumIncrement: Number(row.minimum_increment),
      currentPrice: current.highestBid ?? current.minimumNextBid,
      minimumNextBid: current.minimumNextBid,
      leadingBidder: current.leadingBidder,
      version: current.version,
      bidCount: current.bidCount,
    };
  };
}

export type GetAuctionView = ReturnType<typeof createAuctionView>;
