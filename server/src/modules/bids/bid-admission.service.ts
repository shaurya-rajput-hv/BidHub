
import {
  countPendingRequests,
  createPendingRequests,
  findAuctionForAdmission,
  findLatestSequenceNumber,
  findPendingRequests,
  findRequestByIdempotencyKey,
} from "./bid.repository.js";

import type { ValidatedBidRequest } from "./bid.types.js";
import { BID_CONFIG } from "../../config/bid.config.js";
import { bidQueue } from "../../infrastructure/queue/bid.queue.js";
import { notifyBidProcessor } from "./bid-processor.js";

interface AuctionAdmissionInfo {
  id: string;
  status: string;
  start_time: Date;
  end_time: Date;
}

type PersistedBidRequest =
  Awaited<ReturnType<typeof createPendingRequests>>[number];

type AdmissionResult =
  | { kind: "existing"; request: PersistedBidRequest }
  | { kind: "admitted"; request: PersistedBidRequest };

interface BufferedBid {
  userId: string;
  input: ValidatedBidRequest;
  sequenceNumber: string;
  admittedAt: Date;
  completion: Promise<AdmissionResult>;
  resolve: (result: AdmissionResult) => void;
  reject: (error: unknown) => void;
}

let auctionInfo: AuctionAdmissionInfo | null = null;
let lastSequence = 0n;
let admissionBlocked = false;

let admissionBuffer: BufferedBid[] = [];
let inFlightAdmission: BufferedBid[] = [];
let admissionFlushTimer: ReturnType<typeof setTimeout> | null = null;
let admissionFlushInProgress: Promise<void> | null = null;
let inFlightAdmissionCount = 0;


// Serializes admission checks and sequence assignment.
let admissionTail: Promise<void> = Promise.resolve();


export class BidAdmissionError extends Error {
  constructor(
    message: string,
    public statusCode: number
  ) {
    super(message);
    this.name = "BidAdmissionError";
  }
}


function scheduleAdmissionFlush() {
  if (
    admissionFlushTimer !== null ||
    admissionBlocked ||
    admissionBuffer.length === 0
  ) {
    return;
  }

  admissionFlushTimer = setTimeout(() => {
    admissionFlushTimer = null;
    void flushAdmissionBuffer();
  }, BID_CONFIG.ADMISSION_FLUSH_INTERVAL_MS);
}

function rejectBufferedRequests(error: unknown) {
  for (const bid of admissionBuffer) {
    bid.reject(error);
  }

  admissionBuffer = [];

  if (admissionFlushTimer !== null) {
    clearTimeout(admissionFlushTimer);
    admissionFlushTimer = null;
  }
}

// Persist a group of buffered requests before placing them in the processing queue.
async function flushAdmissionBuffer(): Promise<void> {
  if (admissionFlushInProgress) {
    return admissionFlushInProgress;
  }

  if (admissionBlocked || admissionBuffer.length === 0) {
    return;
  }

  const batch = admissionBuffer.splice(
    0,
    BID_CONFIG.MAX_ADMISSION_BATCH_SIZE
  );

  inFlightAdmission = batch;
  inFlightAdmissionCount = batch.length;

  const flushOperation = (async () => {
    try {
      if (!auctionInfo) {
        throw new Error("Bid admission has not been initialized.");
      }

      const persistedRequests = await createPendingRequests(
        batch.map((bid) => ({
          auctionId: auctionInfo!.id,
          userId: bid.userId,
          idempotencyKey: bid.input.idempotencyKey,
          sequenceNumber: bid.sequenceNumber,
          amount: bid.input.amount,
          admittedAt: bid.admittedAt,
          confirmSelfOutbid: bid.input.confirmSelfOutbid,
        }))
      );

      if (persistedRequests.length !== batch.length) {
        throw new Error(
          "Database did not return all persisted bid requests."
        );
      }

      // Enqueue the entire persisted batch atomically.
      const enqueued = bidQueue.enqueueBatch(
        persistedRequests.map((request) => ({
          id: request.id,
          auction_id: request.auction_id,
          user_id: request.user_id,
          amount: Number(request.amount),
          sequence_number: String(request.sequence_number),
          admitted_at: request.admitted_at,
          confirm_self_outbid: request.confirm_self_outbid,
        }))
      );

      if (!enqueued) {
        throw new Error(
          "Persisted bid batch could not enter the queue. Recovery is required."
        );
      }

      // Resolve requests only after persistence and queue insertion succeed.
      for (let index = 0; index < batch.length; index++) {
        batch[index].resolve({
          kind: "admitted",
          request: persistedRequests[index],
        });
      }

      notifyBidProcessor();
    } catch (error) {
      admissionBlocked = true;

      for (const bid of batch) {
        bid.reject(error);
      }

      rejectBufferedRequests(error);

      console.error(
        "Bid admission batch failed. Recovery is required:",
        error
      );
    } finally {
      inFlightAdmissionCount = 0;
      inFlightAdmission = [];
      admissionFlushInProgress = null;

      if (!admissionBlocked && admissionBuffer.length > 0) {
        scheduleAdmissionFlush();
      }
    }
  })();

  admissionFlushInProgress = flushOperation;

  return flushOperation;
}

// Load durable state and restore pending bids before accepting new requests.
export async function initializeBidAdmission(auctionId: string) {
  admissionBlocked = true;
  auctionInfo = null;

  const [auction, sequence, pendingRequests] = await Promise.all([
    findAuctionForAdmission(auctionId),
    findLatestSequenceNumber(auctionId),
    findPendingRequests(auctionId),
  ]);

  if (!auction) {
    throw new Error("Auction not found during bid admission initialization.");
  }

  if (pendingRequests.length > BID_CONFIG.MAX_QUEUE_CAPACITY) {
    throw new Error(
      "Pending requests exceed the configured queue capacity."
    );
  }

  const restored = bidQueue.enqueueBatch(
    pendingRequests.map((request) => ({
      id: request.id,
      auction_id: request.auction_id,
      user_id: request.user_id,
      amount: Number(request.amount),
      sequence_number: String(request.sequence_number),
      admitted_at: request.admitted_at,
      confirm_self_outbid: request.confirm_self_outbid,
    }))
  );

  if (!restored) {
    throw new Error("Failed to restore pending bid requests.");
  }

  auctionInfo = auction;
  lastSequence = BigInt(sequence);
  admissionBlocked = false;

  if (pendingRequests.length > 0) {
    notifyBidProcessor();
  }
}

// Keep the in-memory admission status synchronized with the auction lifecycle.
export function updateBidAdmissionStatus(status: string) {
  if (auctionInfo) {
    auctionInfo.status = status;
  }
}

// Admit one request while preserving server arrival order.
export function admitBid(
  userId: string,
  input: ValidatedBidRequest
): Promise<AdmissionResult> {
  const admittedAt = new Date();

  let resolveCompletion!: (result: AdmissionResult) => void;
  let rejectCompletion!: (error: unknown) => void;

  const completion = new Promise<AdmissionResult>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });

  const operation = admissionTail.then(async () => {
    try {
      if (!auctionInfo) {
        throw new Error("Bid admission has not been initialized.");
      }

      if (admissionBlocked) {
        throw new BidAdmissionError(
          "Bid admission is temporarily unavailable. Please try again.",
          503
        );
      }

      // Check in-memory requests first to avoid an idempotency race.
      const buffered = [...inFlightAdmission, ...admissionBuffer].find(
        (bid) =>
          bid.userId === userId &&
          bid.input.idempotencyKey === input.idempotencyKey
      );

      if (buffered) {
        const samePayload =
          buffered.input.amount === input.amount &&
          buffered.input.confirmSelfOutbid === input.confirmSelfOutbid;

        if (!samePayload) {
          throw new BidAdmissionError(
            "Idempotency key was already used with a different request.",
            409
          );
        }

        buffered.completion.then(
          (result) => {
            resolveCompletion({
              kind: "existing",
              request: result.request,
            });
          },
          rejectCompletion
        );

        return;
      }

      // Then check requests already persisted in PostgreSQL.
      const existing = await findRequestByIdempotencyKey(
        userId,
        input.idempotencyKey
      );

      if (existing) {
        const samePayload =
          Number(existing.amount) === input.amount &&
          existing.confirm_self_outbid === input.confirmSelfOutbid;

        if (!samePayload) {
          throw new BidAdmissionError(
            "Idempotency key was already used with a different request.",
            409
          );
        }

        resolveCompletion({
          kind: "existing",
          request: existing,
        });

        return;
      }

      // The end time is exclusive.
      if (
        auctionInfo.status !== "LIVE" ||
        admittedAt < new Date(auctionInfo.start_time) ||
        admittedAt >= new Date(auctionInfo.end_time)
      ) {
        throw new BidAdmissionError(
          "The auction is not accepting bids.",
          409
        );
      }

      const pendingCount = await countPendingRequests(auctionInfo.id);

      // A flush may have failed while the database query was running.
      if (admissionBlocked) {
        throw new BidAdmissionError(
          "Bid admission is temporarily unavailable. Please try again.",
          503
        );
      }

      const unresolvedCount =
        pendingCount +
        admissionBuffer.length +
        inFlightAdmissionCount;

      if (unresolvedCount >= BID_CONFIG.MAX_QUEUE_CAPACITY) {
        throw new BidAdmissionError(
          "The bid queue is currently full. Please try again.",
          503
        );
      }

      const nextSequence = lastSequence + 1n;
      lastSequence = nextSequence;

      const bufferedBid: BufferedBid = {
        userId,
        input,
        sequenceNumber: nextSequence.toString(),
        admittedAt,
        completion,
        resolve: resolveCompletion,
        reject: rejectCompletion,
      };

      admissionBuffer.push(bufferedBid);

      if (
        admissionBuffer.length >= BID_CONFIG.MAX_ADMISSION_BATCH_SIZE
      ) {
        void flushAdmissionBuffer();
      } else {
        scheduleAdmissionFlush();
      }
    } catch (error) {
      rejectCompletion(error);
    }
  });

  // Keep the admission chain alive after individual request failures.
  admissionTail = operation.then(
    () => undefined,
    () => undefined
  );

  return completion;
}

// Stop new admissions and persist every request already admitted.
export async function closeBidAdmissionAndFlush(): Promise<void> {
  // Place closure inside the admission chain so earlier requests finish first.
  const closureOperation = admissionTail.then(async () => {
    if (admissionBlocked) {
      throw new Error(
        "Cannot close auction: bid admission requires recovery."
      );
    }

    // Block new admissions after all earlier admission operations finish.
    if (auctionInfo) {
      auctionInfo.status = "FINALIZING";
    }

    // Cancel the scheduled flush; closure will flush the buffer itself.
    if (admissionFlushTimer !== null) {
      clearTimeout(admissionFlushTimer);
      admissionFlushTimer = null;
    }

    // Flush every remaining buffered batch.
    while (admissionBuffer.length > 0 || admissionFlushInProgress) {
      if (admissionBlocked) {
        throw new Error(
          "Cannot close auction: admission buffer could not be persisted."
        );
      }

      await flushAdmissionBuffer();
    }

    if (admissionBlocked) {
      throw new Error(
        "Cannot close auction: admission buffer could not be persisted."
      );
    }
  });

  // Ensure later admission operations execute after closure.
  admissionTail = closureOperation.then(
    () => undefined,
    () => undefined
  );

  await closureOperation;
}
