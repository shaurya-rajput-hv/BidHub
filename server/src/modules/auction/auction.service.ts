
import {
  findAuction,
  findBidHistory,
} from "./auction.repository.js";

// Fetch auction details and calculate its display values.
export async function getAuctionDetails() {
  const auction = await findAuction();

  if (!auction) {
    return null;
  }

  const bidHistory = await findBidHistory(auction.id);

  const currentPrice =
    auction.highest_bid ?? auction.starting_price;

  const minimumNextBid =
    auction.highest_bid === null
      ? auction.starting_price
      : Number(auction.highest_bid) +
        Number(auction.minimum_increment);

  const serverTime = new Date();
  const endTime = new Date(auction.end_time);

  const remainingMilliseconds = Math.max(
    0,
    endTime.getTime() - serverTime.getTime()
  );

  return {
    id: auction.id,
    title: auction.title,
    description: auction.description,
    imageUrl: auction.image_url,

    currentPrice: Number(currentPrice),
    leadingBidder: auction.leading_bidder_id
      ? {
          id: auction.leading_bidder_id,
          name: auction.leading_bidder_name,
        }
      : null,

    status: auction.status,
    minimumNextBid: Number(minimumNextBid),

    countdown: {
      serverTime: serverTime.toISOString(),
      endTime: endTime.toISOString(),
      remainingMilliseconds,
    },

    bidHistory: bidHistory.map((bid) => ({
      id: bid.id,
      amount: Number(bid.amount),
      bidder: {
        id: bid.bidder_id,
        name: bid.bidder_name,
      },
      admittedAt: bid.admitted_at,
      sequenceNumber: String(bid.sequence_number),
    })),
  };
}
