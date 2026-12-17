import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import jwt from "jsonwebtoken";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";
import { DEMO_PASSWORD,
  JWT_SECRET,
  startTestServer,
  type TestServer,
} from "./helpers/test-server.js";

const ALICE = "bidder1@bidhub.test";
const BOB = "bidder2@bidhub.test";
const AUCTIONEER = "auctioneer@bidhub.test";

let db: TestDatabase;

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);
});

after(async () => {
  await db?.stop();
});

// Put the one auction back to its start. It ends after the given time.
async function resetAuction(endsInMs: number) {
  await db.pool.query("DELETE FROM bids");
  await db.pool.query(
    `UPDATE auctions SET status = 'UPCOMING', start_time = now() - interval '1 minute',
       end_time = now() + $1 * interval '1 millisecond', highest_bid = NULL,
       leading_bidder_id = NULL, winner_id = NULL, bid_count = 0`,
    [endsInMs]
  );
}

beforeEach(() => resetAuction(600_000));

async function post(
  server: TestServer,
  path: string,
  cookie: string | null,
  body: unknown = {},
  headers: Record<string, string> = {}
) {
  const response = await fetch(server.url + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });

  return { code: response.status, body: await response.json() };
}

async function getAuction(server: TestServer) {
  const response = await fetch(`${server.url}/auction`);
  return (await response.json()).auction;
}

async function waitForStatus(server: TestServer, status: string) {
  for (let i = 0; i < 300; i++) {
    const auction = await getAuction(server);
    if (auction.status === status) return auction;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  assert.fail(`The auction never became ${status}.`);
}

test("two people bid, and each reply is the final result", async () => {
  const server = await startTestServer(db);

  try {
    const alice = await server.login(ALICE);
    const bob = await server.login(BOB);

    const first = await post(server, "/bids", alice, { amount: 50_000 });
    const low = await post(server, "/bids", bob, { amount: 50_000 });
    const higher = await post(server, "/bids", bob, { amount: 60_000 });

    assert.equal(first.code, 200);
    assert.equal(first.body.status, "ACCEPTED");
    assert.equal(low.code, 200);
    assert.equal(low.body.reason, "BID_TOO_LOW");
    assert.equal(low.body.minimumNextBid, 50_100);
    assert.equal(higher.body.status, "ACCEPTED");

    const auction = await getAuction(server);
    assert.equal(auction.currentPrice, 60_000);
    assert.equal(auction.minimumNextBid, 60_100);
    assert.equal(auction.leadingBidder.name, "Bidder Two");
    assert.equal(auction.bidCount, 2);
    const history = await (await fetch(`${server.url}/auction/${auction.id}/bids`)).json();
    assert.deepEqual(
      history.bids.map((bid: Record<string, any>) => [
        bid.bidNumber,
        bid.bidder.name,
        bid.amount,
      ]),
      [
        [2, "Bidder Two", 60_000],
        [1, "Bidder One", 50_000],
      ]
    );

    assert.equal((await post(server, "/bids", null, { amount: 70_000 })).code, 401);
    assert.equal((await post(server, "/bids", alice, { amount: "700" })).code, 400);
    assert.equal((await post(server, "/bids", alice, { amount: -1 })).code, 400);
  } finally {
    await server.stop();
  }
});

test("a late bid is stopped before the login, and the winner is saved", async () => {
  await resetAuction(2_500);
  const server = await startTestServer(db);

  try {
    const alice = await server.login(ALICE);
    const bid = await post(server, "/bids", alice, { amount: 50_000 });
    assert.equal(bid.body.status, "ACCEPTED");

    await waitForStatus(server, "FINALIZING");
    const late = await post(server, "/bids", null, { amount: 90_000 });
    assert.deepEqual(late, {
      code: 200,
      body: { status: "REJECTED", reason: "TOO_LATE" },
    });

    await waitForStatus(server, "CLOSED");
    const { rows } = await db.pool.query(
      `SELECT highest_bid::int AS price, winner_id = leading_bidder_id AS leader_won,
         now() - end_time >= interval '3 seconds' AS waited
       FROM auctions`
    );
    assert.deepEqual(rows, [{ price: 50_000, leader_won: true, waited: true }]);
  } finally {
    await server.stop();
  }
});

test("with the Nginx clock, a bid stamped before the end still counts after it", async () => {
  await resetAuction(1_500);
  const server = await startTestServer(db, { ARRIVAL_CLOCK: "nginx" });

  try {
    const alice = await server.login(ALICE);
    const { rows } = await db.pool.query("SELECT end_time FROM auctions");
    const end = rows[0].end_time.getTime();
    const stamp = (time: number) => ({ "X-Received-At": (time / 1000).toFixed(3) });

    await waitForStatus(server, "FINALIZING");
    const onTime = await post(server, "/bids", alice, { amount: 50_000 }, stamp(end - 1));
    const late = await post(server, "/bids", alice, { amount: 60_000 }, stamp(end + 1));
    const noStamp = await post(server, "/bids", alice, { amount: 70_000 });

    assert.equal(onTime.body.status, "ACCEPTED");
    assert.equal(late.body.reason, "TOO_LATE");
    assert.equal(noStamp.code, 500);

    const auction = await waitForStatus(server, "CLOSED");
    assert.equal(auction.currentPrice, 50_000);
  } finally {
    await server.stop();
  }
});

test("only the auctioneer can end the auction early, and then bids are refused", async () => {
  const server = await startTestServer(db);

  try {
    const alice = await server.login(ALICE);
    const auctioneer = await server.login(AUCTIONEER);
    const { id } = await waitForStatus(server, "LIVE");
    await post(server, "/bids", alice, { amount: 50_000 });

    assert.equal((await post(server, `/auction/${id}/end`, alice)).code, 403);
    assert.equal((await post(server, `/auction/${id}/end`, auctioneer)).code, 202);

    // The door still knows the original end, so PostgreSQL refuses this one.
    const late = await post(server, "/bids", await server.login(BOB), { amount: 60_000 });
    assert.equal(late.body.reason, "TOO_LATE");

    const auction = await waitForStatus(server, "CLOSED");
    assert.equal(auction.currentPrice, 50_000);
    assert.equal(auction.leadingBidder.name, "Bidder One");
  } finally {
    await server.stop();
  }
});

test("the history comes in pages that new bids do not shift", async () => {
  const server = await startTestServer(db);
  const { rows } = await db.pool.query("SELECT id FROM auctions");
  const addBids = (from: number, to: number) =>
    db.pool.query(
      `INSERT INTO bids (auction_id, bid_number, user_id, amount, received_at)
       SELECT $1, n, (SELECT id FROM users WHERE email = $4), n * 10000, now()
       FROM generate_series($2::int, $3::int) AS n`,
      [rows[0].id, from, to, ALICE]
    );
  const getPage = async (query: string, id = rows[0].id) => {
    const response = await fetch(`${server.url}/auction/${id}/bids${query}`);
    const { bids } = await response.json();
    return { code: response.status, numbers: bids?.map((bid: any) => bid.bidNumber) };
  };

  try {
    await addBids(1, 25);
    assert.deepEqual((await getPage("")).numbers, [25, 24, 23, 22, 21, 20, 19, 18, 17, 16]);

    await addBids(26, 30);
    assert.deepEqual((await getPage("?before=16&limit=12")).numbers, [15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
    assert.deepEqual((await getPage("?before=4")).numbers, [3, 2, 1]);
    assert.deepEqual((await getPage("?before=1")).numbers, []);

    for (const bad of ["?limit=0", "?limit=51", "?limit=x", "?before=-1", "?before=1.5", "?before="]) {
      assert.equal((await getPage(bad)).code, 400, bad);
    }
    assert.equal((await getPage("", "00000000-0000-4000-8000-000000000000")).code, 404);
  } finally {
    await server.stop();
  }
});

test("fresh=1 reads the database, not the copy in memory", async () => {
  const server = await startTestServer(db);
  const getPrice = async (query = "") => {
    const response = await fetch(`${server.url}/auction${query}`);
    return (await response.json()).auction.currentPrice;
  };

  try {
    // Changed without an announcement, so the copy is behind for up to 2 seconds.
    await db.pool.query("UPDATE auctions SET starting_price = 77700, highest_bid = NULL");
    assert.equal(await getPrice("?fresh=1"), 77_700);
    assert.notEqual(await getPrice(), 77_700);
  } finally {
    await db.pool.query("UPDATE auctions SET starting_price = 10000");
    await server.stop();
  }
});

test("the page address and secure cookies come from the settings", async () => {
  const server = await startTestServer(db, {
    CLIENT_ORIGIN: "https://bids.example",
    COOKIE_SECURE: "true",
  });

  try {
    const response = await fetch(`${server.url}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: ALICE, password: DEMO_PASSWORD }),
    });

    assert.match(response.headers.getSetCookie()[0], /; Secure/);
    assert.equal(
      response.headers.get("access-control-allow-origin"),
      "https://bids.example"
    );
  } finally {
    await server.stop();
  }

  await assert.rejects(startTestServer(db, { COOKIE_SECURE: "yes" }), /COOKIE_SECURE/);
});

test("a script that sends many bids at once gets 10 through", async () => {
  const server = await startTestServer(db);

  try {
    const alice = await server.login(ALICE);
    const bob = await server.login(BOB);
    const bid = (cookie: string, amount: number) =>
      post(server, "/bids", cookie, { amount, confirmSelfOutbid: true });

    const replies = await Promise.all(
      Array.from({ length: 50 }, (_, i) => bid(alice, 50_000 + i * 100))
    );
    const refused = replies.filter((reply) => reply.code === 429);

    assert.equal(refused.length, 40);
    assert.match(refused[0].body.message, /too many bids/);
    assert.equal((await bid(bob, 90_000)).body.status, "ACCEPTED");

    await new Promise((resolve) => setTimeout(resolve, 1_100));
    assert.equal((await bid(alice, 95_000)).body.status, "ACCEPTED");
  } finally {
    await server.stop();
  }
});

test("the server survives losing every database connection", async () => {
  const server = await startTestServer(db);
  const dropAll = () =>
    db.pool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()`
    );

  try {
    const alice = await server.login(ALICE);

    // 10 for bids, 3 for reads and 1 for listening.
    assert.equal((await dropAll()).rowCount, 14);

    const bid = await post(server, "/bids", alice, { amount: 50_000 });
    assert.equal(bid.body.status, "ACCEPTED");
    assert.match(server.output(), /Control connection lost. Trying again/);
  } finally {
    await server.stop();
  }
});

test("the token decides who may bid, and nobody can change their own role", async () => {
  const server = await startTestServer(db);

  try {
    const alice = await server.login(ALICE);
    const auctioneer = await server.login(AUCTIONEER);
    const me = (cookie: string) =>
      fetch(`${server.url}/auth/me`, { headers: { cookie } });
    const { userId } = await (await me(alice)).json();
    const bid = (cookie: string) => post(server, "/bids", cookie, { amount: 50_000 });

    assert.equal((await (await me(auctioneer)).json()).role, "AUCTIONEER");
    assert.equal((await bid(auctioneer)).code, 403);

    // Alice rewrites her role but cannot sign the token again.
    const [header, , signature] = alice.split("=")[1].split(".");
    const payload = Buffer.from(
      JSON.stringify({ userId, role: "AUCTIONEER", exp: 9_999_999_999 })
    ).toString("base64url");
    const edited = `token=${header}.${payload}.${signature}`;
    const { id } = await getAuction(server);
    assert.equal((await post(server, `/auction/${id}/end`, edited)).code, 401);

    // A correctly signed token from before roles existed.
    assert.equal((await bid(`token=${jwt.sign({ userId }, JWT_SECRET)}`)).code, 401);
    assert.equal(
      (await bid(`token=${jwt.sign({ userId, role: "BIDDER" }, "wrong-secret")}`)).code,
      401
    );

    assert.equal((await getAuction(server)).bidCount, 0);
    assert.equal((await bid(alice)).body.status, "ACCEPTED");
  } finally {
    await server.stop();
  }
});

test("an empty database or one with the old tables gives a clear message", async () => {
  const old = await startTestDatabase();

  try {
    await assert.rejects(startTestServer(old), /npm run db:setup/);

    // The part of the version 1 table that the server reads first.
    await old.pool.query(
      `CREATE TABLE users (id UUID PRIMARY KEY, name TEXT);
       CREATE TABLE auctions (
         id UUID PRIMARY KEY, title TEXT, description TEXT, image_url TEXT,
         starting_price BIGINT, minimum_increment BIGINT, start_time TIMESTAMPTZ,
         end_time TIMESTAMPTZ, highest_bid BIGINT, leading_bidder_id UUID,
         status TEXT, version BIGINT
       )`
    );
    await assert.rejects(startTestServer(old), /npm run db:setup/);
  } finally {
    await old.stop();
  }
});
