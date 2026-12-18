import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTimeLeft } from "../src/lib/time-left.ts";

test("the time left is easy to read", () => {
  const cases: [number, string][] = [
    [-5_000, "00:00"],
    [0, "00:00"],
    [1, "00:01"],
    [59_999, "01:00"],
    [249_000, "04:09"],
    [3_600_000, "1:00:00"],
    [86_400_000 + 3_849_000, "1d 01:04:09"],
  ];

  for (const [ms, text] of cases) assert.equal(formatTimeLeft(ms), text);
});
