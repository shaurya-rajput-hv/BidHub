
import { io } from "socket.io-client";

const socket = io("http://localhost:3000", {
  transports: ["websocket"],
  extraHeaders: {
    Cookie: process.env.BIDHUB_COOKIE ?? "",
  },
});

socket.on("connect", () => {
  console.log("CONNECTED:", socket.id);
});

socket.on("connect_error", (error) => {
  console.log("CONNECTION REJECTED:", error.message);
});

socket.on("bid:accepted", (data) => {
  console.log("BID ACCEPTED EVENT:", data);
});

socket.on("auction:update", (data) => {
  console.log("AUCTION UPDATE:", data);
});

socket.on("auction:status", (data) => {
  console.log("AUCTION STATUS:", data);
});

socket.on("auction:closed", (data) => {
  console.log("AUCTION CLOSED:", data);
});

socket.on("bid:result", (data) => {
  console.log("PERSONAL BID RESULT:", data);
});

socket.on("bid:outbid", (data) => {
  console.log("OUTBID NOTIFICATION:", data);
});

socket.on("disconnect", (reason) => {
  console.log("DISCONNECTED:", reason);
});