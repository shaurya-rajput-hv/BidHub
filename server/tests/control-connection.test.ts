import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test, type TestContext } from "node:test";
import { createControlConnection } from "../src/infrastructure/database/control-connection.js";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { createAuctionState } from "../src/modules/auction/auction-state.js";
import { judgeBid } from "../src/modules/bids/judge-bid.js";
import { createAuction, createBidders } from "./helpers/auctions.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";

const NEVER = 3_600_000;

let db: TestDatabase;
let bidders: string[];

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);
  bidders = await createBidders(db.pool, 20);
});

after(async () => {
  await db?.stop();
});

// The listening part of one server.
async function startServer(
  t: TestContext,
  auctionId: string,
  options: {
    name?: string;
    serverId?: string;
    heartbeatEveryMs?: number;
    reloadEveryMs?: number;
    reconnectAfterMs?: number;
  } = {}
) {
  const state = createAuctionState();
  const { name = "control", ...timing } = options;
  const control = createControlConnection({
    config: { ...db.config, application_name: name },
    auctionId,
    state,
    reloadEveryMs: NEVER, // only messages, unless a test says otherwise
    reconnectAfterMs: 20,
    ...timing,
  });

  t.after(() => control.stop());
  await control.start();

  return { state, control };
}

function bid(auctionId: string, bidder: number, rupees: number) {
  return judgeBid(db.pool, {
    auctionId,
    userId: bidders[bidder],
    amount: rupees * 100,
    receivedAt: new Date(),
    confirmSelfOutbid: true,
  });
}

async function waitFor(condition: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.fail("The expected state was never reached.");
}

function dropConnection(name: string) {
  return db.pool.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1",
    [name]
  );
}

test("every server hears about a bid and knows the new price and leader", async (t) => {
  const auction = await createAuction(db.pool);
  const a = await startServer(t, auction.id);
  const b = await startServer(t, auction.id);

  assert.equal(a.state.get()?.highestBid, null);
  assert.equal(a.state.get()?.minimumNextBid, 10_000);

  await bid(auction.id, 0, 500);

  for (const { state } of [a, b]) {
    await waitFor(() => state.get()?.bidCount === 1);
    assert.deepEqual(state.get(), {
      status: "LIVE",
      endTime: auction.endTime,
      bidCount: 1,
      highestBid: 50_000,
      minimumNextBid: 50_100,
      leadingBidder: { id: bidders[0], name: "Bidder 1" },
    });
  }
});

test("bids for another auction are ignored", async (t) => {
  const mine = await createAuction(db.pool);
  const other = await createAuction(db.pool);
  const { state } = await startServer(t, mine.id);

  await bid(other.id, 0, 900);
  await bid(mine.id, 1, 500);
  await waitFor(() => state.get()?.bidCount === 1);

  assert.equal(state.get()?.highestBid, 50_000);
});

test("no bid is missed when a server starts in the middle of a rush", async (t) => {
  const auction = await createAuction(db.pool);
  const rush = Promise.all(
    Array.from({ length: 300 }, (_, i) => bid(auction.id, i % 20, 100 + i))
  );
  const servers = await Promise.all(
    Array.from({ length: 5 }, () => startServer(t, auction.id))
  );

  await rush;

  // There is no reload in this test, so this needs every message to be right.
  for (const { state } of servers) {
    await waitFor(() => state.get()?.highestBid === 39_900);
  }
});

test("an old message never lowers the price", () => {
  const state = createAuctionState();
  const leadingBidder = { id: "a", name: "Alice" };
  const message = (bidNumber: number, highestBid: number) => ({
    type: "bid" as const,
    auctionId: "x",
    receivedAt: "",
    bidNumber,
    highestBid,
    minimumNextBid: highestBid + 100,
    leadingBidder,
  });

  // Without a price, a message alone is not enough to know the whole state.
  state.applyBid(message(1, 50_000));
  assert.equal(state.get(), null);

  state.replace({
    status: "LIVE",
    endTime: new Date(),
    bidCount: 7,
    highestBid: 70_000,
    minimumNextBid: 70_100,
    leadingBidder,
  });
  state.applyBid(message(6, 60_000));
  state.applyBid(message(7, 65_000));
  assert.equal(state.get()?.highestBid, 70_000);

  state.applyBid(message(8, 80_000));
  assert.equal(state.get()?.highestBid, 80_000);
});

test("a lost message is repaired by reading the real row", async (t) => {
  const auction = await createAuction(db.pool);
  const { state } = await startServer(t, auction.id, {
    heartbeatEveryMs: 20,
    reloadEveryMs: 50,
  });

  // Changes the price without an announcement.
  await db.pool.query(
    "UPDATE auctions SET highest_bid = 80000, bid_count = 4 WHERE id = $1",
    [auction.id]
  );

  await waitFor(() => state.get()?.highestBid === 80_000);
});

test("the price is forgotten when the connection breaks, and is right again after", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const auction = await createAuction(db.pool);
  const { state } = await startServer(t, auction.id, {
    name: "cut-me",
    reconnectAfterMs: 200,
  });
  await bid(auction.id, 0, 500);
  await waitFor(() => state.get()?.bidCount === 1);

  await dropConnection("cut-me");
  await waitFor(() => state.get() === null);
  await bid(auction.id, 1, 600); // nobody is listening now

  await waitFor(() => state.get() !== null);
  assert.equal(state.get()?.highestBid, 60_000);

  // It is really listening again, not only reading once.
  await bid(auction.id, 2, 700);
  await waitFor(() => state.get()?.highestBid === 70_000);
  assert.equal(log.mock.callCount(), 1);
});

// The same rule that closing the auction uses.
async function isAlive(serverId: string) {
  const { rows } = await db.pool.query(
    `SELECT last_seen > clock_timestamp() - interval '5 seconds' AS alive
     FROM servers WHERE id = $1`,
    [serverId]
  );

  return rows[0]?.alive as boolean | undefined;
}

test("running servers are alive, and a stopped one is dead after 5 seconds", async (t) => {
  const auction = await createAuction(db.pool);
  const [a, b] = [randomUUID(), randomUUID()];
  const serverA = await startServer(t, auction.id, { serverId: a });
  await startServer(t, auction.id, { serverId: b });

  assert.equal(await isAlive(a), true);
  assert.equal(await isAlive(b), true);

  await serverA.control.stop();
  const stopped = performance.now();

  // A short silence is not enough.
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  assert.equal(await isAlive(a), true);

  while (await isAlive(a)) {
    assert.ok(performance.now() - stopped < 7_000, "still alive after 7 seconds");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  assert.equal(await isAlive(b), true, "the other server kept its heartbeat");
});

test("a server whose connection drops is alive again under the same ID", async (t) => {
  t.mock.method(console, "error", () => {});
  const auction = await createAuction(db.pool);
  const serverId = randomUUID();
  await startServer(t, auction.id, { name: "heartbeat", serverId });

  await dropConnection("heartbeat");
  await db.pool.query("DELETE FROM servers WHERE id = $1", [serverId]);

  for (let i = 0; !(await isAlive(serverId)); i++) {
    assert.ok(i < 300, "it never came back");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});

test("servers that stopped long ago are forgotten", async (t) => {
  const auction = await createAuction(db.pool);
  const [old, recent] = [randomUUID(), randomUUID()];
  await db.pool.query(
    `INSERT INTO servers (id, last_seen)
     VALUES ($1, now() - interval '2 hours'), ($2, now() - interval '10 minutes')`,
    [old, recent]
  );

  await startServer(t, auction.id);

  assert.equal(await isAlive(old), undefined);
  assert.equal(await isAlive(recent), false);
});
