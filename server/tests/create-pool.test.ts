import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Pool } from "pg";
import {
  createPool,
  openAllConnections,
} from "../src/infrastructure/database/create-pool.js";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { judgeBid } from "../src/modules/bids/judge-bid.js";
import { createAuction, createBidders } from "./helpers/auctions.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";

const QUERY_CANCELED = { code: "57014" };

let db: TestDatabase;

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);
});

after(async () => {
  await db?.stop();
});

// Close every connection of one pool from PostgreSQL's side, like a restart does.
async function dropConnections(applicationName: string) {
  const { rowCount } = await db.pool.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
     WHERE application_name = $1`,
    [applicationName]
  );

  return rowCount;
}

async function waitUntilEmpty(pool: Pool) {
  for (let i = 0; i < 200 && pool.totalCount > 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(pool.totalCount, 0);
}

test("a bid goes through while every read connection is busy", async () => {
  const bidPool = createPool("bid", { ...db.config, max: 10 });
  const readPool = createPool("read", { ...db.config, max: 3 });

  try {
    const auction = await createAuction(db.pool);
    const [bidder] = await createBidders(db.pool, 1);
    let readsFinished = 0;

    // Three reads take all the connections, and three more wait for one.
    const reads = Array.from({ length: 6 }, () =>
      readPool.query("SELECT pg_sleep(1)").then(() => readsFinished++)
    );

    const result = await judgeBid(bidPool, {
      auctionId: auction.id,
      userId: bidder,
      amount: 20_000,
      receivedAt: new Date(),
      confirmSelfOutbid: false,
    });

    assert.equal(result.status, "ACCEPTED");
    assert.equal(readPool.waitingCount, 3);
    assert.equal(readsFinished, 0);
    await Promise.all(reads);
  } finally {
    await Promise.all([bidPool.end(), readPool.end()]);
  }
});

test("all connections are opened at the start", async () => {
  const pool = createPool("test", { ...db.config, max: 4 });

  try {
    await openAllConnections(pool);
    assert.equal(pool.idleCount, 4);
  } finally {
    await pool.end();
  }
});

test("a query that runs too long is stopped and its connection is reused", async () => {
  const pool = createPool("test", {
    ...db.config,
    max: 1,
    statement_timeout: 100,
  });

  try {
    await assert.rejects(pool.query("SELECT pg_sleep(5)"), QUERY_CANCELED);
    assert.equal((await pool.query("SELECT 1 AS one")).rows[0].one, 1);
  } finally {
    await pool.end();
  }
});

test("the limit is ten seconds by default", async () => {
  const pool = createPool("test", { ...db.config, max: 1 });

  try {
    const { rows } = await pool.query("SHOW statement_timeout");
    assert.equal(rows[0].statement_timeout, "10s");
  } finally {
    await pool.end();
  }
});

test("a pool recovers after losing its idle connections", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const pool = createPool("test", {
    ...db.config,
    max: 3,
    application_name: "idle-test",
  });

  try {
    await openAllConnections(pool);
    assert.equal(await dropConnections("idle-test"), 3);
    await waitUntilEmpty(pool);

    assert.equal(log.mock.callCount(), 3);
    assert.equal((await pool.query("SELECT 1 AS one")).rows[0].one, 1);
  } finally {
    await pool.end();
  }
});

test("losing a connection in the middle of a transaction only fails that work", async () => {
  const pool = createPool("test", {
    ...db.config,
    max: 1,
    application_name: "busy-test",
  });

  try {
    const client = await pool.connect();
    await client.query("BEGIN");

    const lost = new Promise((resolve) => client.once("end", resolve));
    await dropConnections("busy-test");
    await lost;

    await assert.rejects(client.query("SELECT 1"));
    client.release(true);
    assert.equal((await pool.query("SELECT 1 AS one")).rows[0].one, 1);
  } finally {
    await pool.end();
  }
});
