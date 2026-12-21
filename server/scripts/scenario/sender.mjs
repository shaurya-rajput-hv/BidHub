import http from "node:http";
import { parentPort, workerData } from "node:worker_threads";

// Sends its share of the bids at the planned moments, on many connections at once.
const { url, auctionId, bids, connectFirst } = workerData;
const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity, maxFreeSockets: Infinity });
const target = new URL(`${url}/api/auction/${auctionId}/bids`);
let left = bids.length;

function send(bid) {
  const sentAt = Date.now();
  const body = JSON.stringify({ bidId: bid.bidId, amount: bid.amount });
  let finished = false;
  const finish = (result) => {
    if (finished) return;
    finished = true;
    parentPort.postMessage({ bidId: bid.bidId, ms: Date.now() - sentAt, lateBy: sentAt - bid.sendAt, ...result });
    if (--left === 0) agent.destroy();
  };
  const request = http.request(target, {
    method: "POST", agent, timeout: 10_000,
    headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), Cookie: `token=${bid.token}` },
  }, (response) => {
    let text = "";
    response.on("data", (data) => (text += data));
    response.on("error", () => finish({ http: 0 }));
    response.on("end", () => {
      let reply = {};
      try { reply = JSON.parse(text); } catch { /* Nginx's own error page */ }
      finish({ http: response.statusCode, status: reply.status, reason: reply.reason, tried: response.headers["x-answered-by"] });
    });
  });
  request.on("timeout", () => request.destroy());
  request.on("error", () => finish({ http: 0 }));
  request.end(body);
}

// Like browsers that already have the page open: their connections exist before.
if (connectFirst) {
  await Promise.all(bids.map(() => new Promise((resolve) => {
    http.get(`${url}/internal/health`, { agent }, (response) => response.resume().on("end", resolve)).on("error", resolve);
  })));
}

const moments = Map.groupBy(bids, (bid) => bid.sendAt);
for (const [sendAt, group] of moments) setTimeout(() => group.forEach(send), Math.max(0, sendAt - Date.now()));
