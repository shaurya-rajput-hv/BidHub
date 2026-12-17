import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { io, type ManagerOptions, type SocketOptions } from "socket.io-client";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import type { AuctionUpdate } from "../src/infrastructure/sockets/auction-updates.js";
import { judgeBid } from "../src/modules/bids/judge-bid.js";
import { createBidders } from "./helpers/auctions.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";
import { startTestServer, type TestServer } from "./helpers/test-server.js";

const ALICE = "bidder1@bidhub.test";
const BOB = "bidder2@bidhub.test";

let db: TestDatabase;
let a: TestServer;
let b: TestServer;

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);
  [a, b] = await Promise.all([startTestServer(db), startTestServer(db)]);
});

after(async () => {
  await Promise.all([a?.stop(), b?.stop()]);
  await db?.stop();
});

// Resolves with the open connection, or rejects with the reason it was refused.
function watch(
  server: TestServer,
  cookie: string | null,
  options: Partial<ManagerOptions & SocketOptions> = {}
) {
  const updates: AuctionUpdate[] = [];
  const socket = io(server.url, {
    transports: ["websocket"],
    reconnection: false,
    extraHeaders: cookie ? { cookie } : {},
    ...options,
  });

  socket.on("auction:update", (update) => updates.push(update));

  return new Promise<{ updates: AuctionUpdate[]; close: () => void }>(
    (resolve, reject) => {
      socket.on("connect", () =>
        resolve({ updates, close: () => socket.disconnect() })
      );
      socket.on("connect_error", (error) => {
        socket.disconnect();
        reject(error);
      });
    }
  );
}

async function waitFor(condition: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.fail("The expected update never arrived.");
}

test("a bid on server A reaches viewers on both servers", async () => {
  const alice = await a.login(ALICE);
  const viewers = await Promise.all([
    watch(a, alice),
    watch(b, await b.login(BOB)),
  ]);

  try {
    const response = await fetch(`${a.url}/bids`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: alice },
      body: JSON.stringify({ amount: 50_000 }),
    });
    assert.equal((await response.json()).status, "ACCEPTED");

    for (const { updates } of viewers) {
      await waitFor(() => updates.length > 0);
      assert.equal(updates.length, 1);
      assert.equal(updates[0].currentPrice, 50_000);
      assert.equal(updates[0].minimumNextBid, 50_100);
      assert.equal(updates[0].leadingBidder?.name, "Bidder One");
      assert.equal(updates[0].newBids[0].bidNumber, updates[0].bidCount);
    }
  } finally {
    viewers.forEach((viewer) => viewer.close());
  }
});

test("50 quick bids arrive as a few updates with none missing", async () => {
  const viewer = await watch(b, await b.login(BOB));

  try {
    const { rows } = await db.pool.query(
      "SELECT id, bid_count::int AS count FROM auctions"
    );
    const bidders = await createBidders(db.pool, 2);

    for (let i = 0; i < 50; i++) {
      const outcome = await judgeBid(db.pool, {
        auctionId: rows[0].id,
        userId: bidders[i % 2],
        amount: 100_000 + i * 100,
        receivedAt: new Date(),
        confirmSelfOutbid: false,
      });
      assert.equal(outcome.status, "ACCEPTED");
    }

    const first = rows[0].count + 1;
    await waitFor(() => viewer.updates.at(-1)?.bidCount === first + 49);

    assert.deepEqual(
      viewer.updates.flatMap((u) => u.newBids.map((bid) => bid.bidNumber)),
      Array.from({ length: 50 }, (_, i) => first + i)
    );
    assert.ok(viewer.updates.length < 25, `${viewer.updates.length} updates`);
  } finally {
    viewer.close();
  }
});

test("only logged-in users can connect, and only over WebSocket", async () => {
  await assert.rejects(watch(a, null), /Authentication failed/);
  await assert.rejects(watch(a, "token=invented"), /Authentication failed/);
  await assert.rejects(
    watch(a, await a.login(ALICE), { transports: ["polling"] })
  );
});
