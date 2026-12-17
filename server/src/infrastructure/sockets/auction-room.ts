import type { Socket } from "socket.io";

// Join the public auction room.
export function joinAuctionRoom(
  socket: Socket,
  auctionId: string
) {
  socket.join(`auction:${auctionId}`);
}
