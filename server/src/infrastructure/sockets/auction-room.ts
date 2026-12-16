
import type { Socket } from "socket.io";

// Join the public auction room.
export function joinAuctionRoom(
  socket: Socket,
  auctionId: string
) {
  socket.join(`auction:${auctionId}`);
}

// Join the authenticated bidder's private room.
export function joinBidderRoom(socket: Socket) {
  const userId = socket.data.userId as string;

  socket.join(`bidder:${userId}`);
}
