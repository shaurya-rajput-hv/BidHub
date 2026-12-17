import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { createControlConnection } from "../src/infrastructure/database/control-connection.js";
import { setupDatabase } from "../src/infrastructure/database/setup-database.js";
import { createAuctionState } from "../src/modules/auction/auction-state.js";
import type { BidService } from "../src/modules/bids/bid.service.js";
import { createAuction } from "./helpers/auctions.js";
import { startTestDatabase, type TestDatabase } from "./helpers/test-database.js";

let db: TestDatabase;

before(async () => {
  db = await startTestDatabase();
  await setupDatabase(db.pool);
});

after(async () => {
  await db?.stop();
});

test("the auction is not closed while this server holds a bid", async () => {
  // The scheduler uses the app's own pools, which read these settings.
  Object.assign(process.env, {
    DB_HOST: db.config.host,
    DB_PORT: String(db.config.port),
    DB_NAME: db.config.database,
    DB_USER: db.config.user,
    DB_PASSWORD: db.config.password,
    JWT_SECRET: "test-secret",
  });
  const { startAuctionScheduler } = await import(
    "../src/modules/auction/auction-scheduler.service.js"
  );
  const { readPool } = await import("../src/infrastructure/database/db.js");

  const auction = await createAuction(db.pool, { endsIn: -10_000 });
  const serverId = randomUUID();
  const state = createAuctionState();
  const control = createControlConnection({
    config: db.config,
    auctionId: auction.id,
    serverId,
    state,
  });
  let unanswered = 1;

  await control.start();
  const stop = startAuctionScheduler({
    serverId,
    state,
    bids: { auction, unansweredCount: () => unanswered } as unknown as BidService,
    connectedForMs: () => 60_000,
  });
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  try {
    await wait(1_500);
    assert.equal(state.get()?.status, "FINALIZING");

    unanswered = 0;
    await wait(1_000);
    assert.equal(state.get()?.status, "CLOSED");
  } finally {
    stop();
    await control.stop();
    await readPool.end();
  }
});
