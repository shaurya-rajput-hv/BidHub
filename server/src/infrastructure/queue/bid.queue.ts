
import { BID_CONFIG } from "../../config/bid.config.js";

export interface QueuedBid {
  id: string;
  auction_id: string;
  user_id: string;
  amount: number;
  sequence_number: string;
  admitted_at: Date;
  confirm_self_outbid: boolean;
}

class BidQueue {
  private items: QueuedBid[] = [];
  private head = 0;

  // Add one persisted bid only if queue capacity is available.
  enqueue(bid: QueuedBid): boolean {
    return this.enqueueBatch([bid]);
  }

  // Add an entire batch or reject it without adding any requests.
  enqueueBatch(bids: QueuedBid[]): boolean {
    if (bids.length === 0) return true;

    if (bids.length > BID_CONFIG.MAX_QUEUE_CAPACITY - this.size) {
      return false;
    }

    this.items.push(...bids);
    return true;
  }

  // Read the next batch without removing its requests.
  peekBatch(limit = BID_CONFIG.MAX_BATCH_SIZE): QueuedBid[] {
    return this.items.slice(
      this.head,
      this.head + Math.min(limit, BID_CONFIG.MAX_BATCH_SIZE)
    );
  }

  // Acknowledge requests only after their database transaction commits.
  acknowledge(count: number): void {
    if (!Number.isInteger(count) || count < 0 || count > this.size) {
      throw new Error("Invalid queue acknowledgement count.");
    }

    this.head += count;
    this.compact();
  }

  get size(): number {
    return this.items.length - this.head;
  }

  get hasCapacity(): boolean {
    return this.size < BID_CONFIG.MAX_QUEUE_CAPACITY;
  }

  private compact(): void {
    if (this.head > 0 && this.head >= this.items.length / 2) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
  }
}

export const bidQueue = new BidQueue();
