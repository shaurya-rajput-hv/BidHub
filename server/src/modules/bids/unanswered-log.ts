import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { verifyToken } from "../auth/jwt.service.js";
import { parseNginxTime } from "./arrival-time.js";
import { validateBidRequest } from "./bid-request.validator.js";
import type { BidService, NewBid } from "./bid.service.js";

const READ_EVERY_MS = 250;
const CHUNK_BYTES = 256 * 1024;
const NEW_LINE = 10;

// Nginx writes down every bid that got no answer. Each server reads the file from
// the beginning and judges the bids of its auction, with their original time.
// Every server does this; the bid IDs make that harmless.
export function createUnansweredLog({
  path,
  url,
  bids,
}: {
  path: string;
  url: string; // of Nginx
  bids: BidService;
}) {
  const checksSeen = new Set<string>();
  const bidPath = `/api/auction/${bids.auction.id}/bids`;
  let position = 0; // everything before it has been judged
  let fileId: number | null = null;
  let reading: Promise<void> | null = null;
  let stopped = false;

  // Null when the line is no valid bid for this auction. Nobody is owed an
  // answer for those: a server would have refused them too.
  function readBid(line: Record<string, unknown>): NewBid | null {
    if (String(line.uri).split("?")[0] !== bidPath) return null;

    try {
      const receivedAt = parseNginxTime(line.arrivedAt);
      const request = validateBidRequest(JSON.parse(String(line.body)));
      // The login must have been valid when the bid arrived, not now.
      const user = verifyToken(String(line.token), receivedAt);

      if (!request.valid || user.role !== "BIDDER") return null;
      return { ...request.data, userId: user.userId, receivedAt };
    } catch {
      return null;
    }
  }

  async function judgeLine(text: string) {
    let line: Record<string, unknown>;

    try {
      line = JSON.parse(text);
    } catch {
      // Nginx writes whole lines, so this is damage. It may have been a bid, so
      // never read past it: the auction is then void at the time limit.
      throw new Error("The log of unanswered bids has a damaged line.");
    }

    if (typeof line.check === "string") {
      checksSeen.add(line.check);
      return;
    }

    const bid = readBid(line);
    if (bid) await bids.judgeLogged(bid);
  }

  // Judge every complete line after `position`. A failure leaves `position` at
  // the line that failed, so the next round starts there.
  async function readNew() {
    const file = await open(path, "r");

    try {
      // scripts/cluster.mjs starts a new file with every start of Nginx.
      const { ino } = await file.stat();
      if (ino !== fileId) {
        fileId = ino;
        position = 0;
      }

      let rest = Buffer.alloc(0);

      for (;;) {
        const chunk = Buffer.alloc(CHUNK_BYTES);
        const { bytesRead } = await file.read(chunk, 0, CHUNK_BYTES, position + rest.length);
        if (bytesRead === 0) return; // a last line without its end is read later

        rest = Buffer.concat([rest, chunk.subarray(0, bytesRead)]);

        for (let end; (end = rest.indexOf(NEW_LINE)) !== -1; ) {
          await judgeLine(rest.subarray(0, end).toString("utf8"));
          position += end + 1;
          rest = rest.subarray(end + 1);
        }
      }
    } finally {
      await file.close();
    }
  }

  const readOnce = () =>
    (reading ??= readNew().finally(() => {
      reading = null;
    }));

  async function keepReading() {
    let lastProblem = "";

    while (!stopped) {
      try {
        await readOnce();
        lastProblem = "";
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        if (problem !== lastProblem) console.error("Unanswered bids:", problem);
        lastProblem = problem;
      }
      await delay(READ_EVERY_MS);
    }
  }

  void keepReading();

  return {
    // True once every bid that Nginx wrote down before this call is judged. It
    // asks Nginx to add a line and waits until that line has been read.
    async isFullyJudged() {
      const id = randomUUID();
      const response = await fetch(`${url}/internal/log-check?id=${id}`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (!response.ok) return false;

      // Nginx answers just before it writes the line.
      for (let i = 0; i < 10 && !checksSeen.has(id); i++) {
        await readOnce();
        if (!checksSeen.has(id)) await delay(50);
      }

      return checksSeen.delete(id);
    },
    stop() {
      stopped = true;
    },
  };
}

export type UnansweredLog = ReturnType<typeof createUnansweredLog>;
