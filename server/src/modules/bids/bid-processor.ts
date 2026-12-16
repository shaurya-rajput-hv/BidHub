
import { BID_CONFIG } from "../../config/bid.config.js";
import { bidQueue } from "../../infrastructure/queue/bid.queue.js";
import { broadcastBidOutcomes } from "../../infrastructure/sockets/socket-events.js";
import { processBidBatch } from "./bid-batch.service.js";

let isRunning = false;
let wakeConsumer: (() => void) | null = null;
let hasWorkSignal = false;

// Wake the consumer and remember the signal if it is not waiting yet.
export function notifyBidProcessor() {
  hasWorkSignal = true;
  wakeConsumer?.();
}

function waitForWork(delay: number): Promise<void> {
  if (hasWorkSignal) {
    hasWorkSignal = false;
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      wakeConsumer = null;
      resolve();
    }, delay);

    wakeConsumer = () => {
      clearTimeout(timeout);
      wakeConsumer = null;
      hasWorkSignal = false;
      resolve();
    };
  });
}

function waitForRetry(delay: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delay));
}

// Run one consumer. Queue items remain untouched until the transaction commits.
export async function startBidProcessor() {
  if (isRunning) return;

  isRunning = true;
  let retryDelay = BID_CONFIG.RETRY_DELAY_MS;

  try {
    while (isRunning) {
      const batch = bidQueue.peekBatch(BID_CONFIG.MAX_BATCH_SIZE);

      if (batch.length === 0) {
        await waitForWork(1_000);
        continue;
      }

      try {
        const outcomes = await processBidBatch(batch);

        // Broadcast only after the database transaction commits.
        broadcastBidOutcomes(batch[0].auction_id, outcomes);

        // Acknowledge only after successful database commit.
        bidQueue.acknowledge(batch.length);

        retryDelay = BID_CONFIG.RETRY_DELAY_MS;
      } catch (error) {
        console.error("Bid batch processing failed. Retrying:", error);

        await waitForRetry(retryDelay);
        retryDelay = Math.min(retryDelay * 2, 5_000);
      }
    }
  } finally {
    isRunning = false;
  }
}

export function stopBidProcessor() {
  isRunning = false;
  wakeConsumer?.();
}
