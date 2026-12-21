import assert from "node:assert/strict";
import { test } from "node:test";
import { explainLostTie } from "../../client/src/lib/lost-tie.js";

const asha = { id: "a", name: "Asha", number: 5 };
const ravi = { id: "r", name: "Ravi", number: 7 };
const bid = (bidder: typeof asha, ms: number, amount = 60_000) =>
  ({ bidNumber: ms, bidder, amount, receivedAt: new Date(ms).toISOString() });
const explain = (bids: ReturnType<typeof bid>[], userId = "r") => explainLostTie(bids, asha, 60_000, userId);

test("a lost tie is explained with the difference in time", () => {
  assert.match(explain([bid(asha, 500), bid(ravi, 700)])!, /^Asha won with the same amount, ₹600.*That bid reached us 0\.2 seconds before yours\.$/);
  assert.match(explain([bid(asha, 500), bid(ravi, 503)])!, /0\.003 seconds/);
  assert.match(explain([bid(asha, 500), bid(ravi, 1_500)])!, /1 second before/);
});

test("in the same millisecond, the bidder number is the reason", () => {
  assert.match(explain([bid(asha, 500), bid(ravi, 500)])!, /#5 is the lower bidder number/);
});

test("no tie, no explanation", () => {
  assert.equal(explain([bid(asha, 500), bid(ravi, 400, 50_000)]), null);
  assert.equal(explain([bid(asha, 500)]), null);
  assert.equal(explain([bid(asha, 500), bid(ravi, 700)], "a"), null);
});
