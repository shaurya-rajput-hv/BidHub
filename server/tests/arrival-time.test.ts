import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  parseArrivalClock,
  readArrivalTime,
} from "../src/modules/bids/arrival-time.js";

test("reads the time written by Nginx to the exact millisecond", () => {
  const read = (value: string) =>
    readArrivalTime({ "x-received-at": value }, "nginx").toISOString();

  assert.equal(read("1797526799.990"), "2026-12-17T16:59:59.990Z");
  assert.equal(read("1797526800.000"), "2026-12-17T17:00:00.000Z");

  // Every millisecond of one second.
  for (let ms = 0; ms < 1000; ms++) {
    const text = String(ms).padStart(3, "0");
    assert.equal(read(`1797526799.${text}`), `2026-12-17T16:59:59.${text}Z`);
  }
});

test("refuses a missing or broken time instead of guessing", () => {
  assert.throws(() => readArrivalTime({}, "nginx"), /missing or invalid/);

  for (const value of [
    "",
    "now",
    "1797526799",
    "1797526799.99",
    "1797526799990",
    "-1797526799.990",
    " 1797526799.990",
    "2026-12-17T16:59:59.990Z",
  ]) {
    assert.throws(
      () => readArrivalTime({ "x-received-at": value }, "nginx"),
      /missing or invalid/,
      `accepted "${value}"`
    );
  }
});

test("refuses a request that carries two times", async () => {
  // A real request, because Node itself joins repeated headers.
  const server = createServer((req, res) => {
    try {
      readArrivalTime(req.headers, "nginx");
      res.end("accepted");
    } catch {
      res.end("refused");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    const { port } = server.address() as AddressInfo;
    const body = await new Promise<string>((resolve, reject) => {
      request(
        {
          host: "127.0.0.1",
          port,
          headers: { "X-Received-At": ["1797526700.000", "1797526799.990"] },
        },
        (res) => {
          let text = "";
          res.on("data", (chunk) => (text += chunk));
          res.on("end", () => resolve(text));
        }
      )
        .on("error", reject)
        .end();
    });

    assert.equal(body, "refused");
  } finally {
    server.close();
  }
});

test("without Nginx, a time sent by the user is ignored", () => {
  const before = Date.now();
  const time = readArrivalTime({ "x-received-at": "1000000000.000" }, "node");

  assert.ok(time.getTime() >= before && time.getTime() <= Date.now());
});

test("the clock setting is node by default and refuses typing mistakes", () => {
  assert.equal(parseArrivalClock(undefined), "node");
  assert.equal(parseArrivalClock("nginx"), "nginx");
  assert.throws(() => parseArrivalClock("ngnix"), /ARRIVAL_CLOCK/);
});
