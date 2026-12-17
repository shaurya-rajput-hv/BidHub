import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { verifyPassword } from "../src/modules/auth/password.service.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";

const CHECK_VIOLATION = { code: "23514" };
const UNIQUE_VIOLATION = { code: "23505" };
const FOREIGN_KEY_VIOLATION = { code: "23503" };

let db: TestDatabase;
let auctionId: string;
let bidderId: string;

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);

  auctionId = (await db.pool.query("SELECT id FROM auctions")).rows[0].id;
  bidderId = (
    await db.pool.query("SELECT id FROM users WHERE role = 'BIDDER' LIMIT 1")
  ).rows[0].id;
});

after(async () => {
  await db?.stop();
});

function insertBid(bidNumber: number, amount: number, auction = auctionId) {
  return db.pool.query(
    `INSERT INTO bids (auction_id, bid_number, user_id, amount, received_at)
     VALUES ($1, $2, $3, $4, now())`,
    [auction, bidNumber, bidderId, amount]
  );
}

test("setup creates one auctioneer, four bidders and an auction with no bids", async () => {
  const roles = await db.pool.query(
    "SELECT role, count(*)::int AS count FROM users GROUP BY role ORDER BY role"
  );
  const auctions = await db.pool.query(
    "SELECT status, highest_bid, bid_count FROM auctions"
  );
  const user = await db.pool.query("SELECT password_hash FROM users LIMIT 1");

  assert.deepEqual(roles.rows, [
    { role: "AUCTIONEER", count: 1 },
    { role: "BIDDER", count: 4 },
  ]);
  assert.deepEqual(auctions.rows, [
    { status: "UPCOMING", highest_bid: null, bid_count: "0" },
  ]);
  assert.equal(
    await verifyPassword("BidHubDemo@2026", user.rows[0].password_hash),
    true
  );
});

test("setup refuses a database that already has tables and changes nothing", async () => {
  await assert.rejects(setupDatabase(db.pool), /already has tables/);

  const { rows } = await db.pool.query("SELECT count(*)::int AS count FROM users");
  assert.equal(rows[0].count, 5);
});

test("an unknown role is refused", async () => {
  await assert.rejects(
    db.pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ('x', 'x@bidhub.test', 'x', 'ADMIN')`
    ),
    CHECK_VIOLATION
  );
});

test("an auction cannot end before it starts", async () => {
  await assert.rejects(
    db.pool.query(
      `INSERT INTO auctions (title, starting_price, minimum_increment, start_time, end_time)
       VALUES ('x', 100, 1, now(), now() - interval '1 minute')`
    ),
    CHECK_VIOLATION
  );
});

test("bids need a positive amount, a free number and a real auction", async () => {
  await insertBid(1, 10_000);

  await assert.rejects(insertBid(2, -5), CHECK_VIOLATION);
  await assert.rejects(insertBid(1, 20_000), UNIQUE_VIOLATION);
  await assert.rejects(
    insertBid(1, 20_000, "00000000-0000-4000-8000-000000000000"),
    FOREIGN_KEY_VIOLATION
  );
});
