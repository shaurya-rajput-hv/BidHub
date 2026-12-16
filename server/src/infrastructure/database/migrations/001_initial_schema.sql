
-- BidHub V1: Initial database schema
-- Monetary values are stored as integer paise (BIGINT).

-- 1. Users: pre-seeded accounts only.
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(100) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Auctions: stores the latest committed auction state.
CREATE TABLE auctions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title VARCHAR(255) NOT NULL,
    description TEXT,
    image_url TEXT,
    starting_price BIGINT NOT NULL CHECK (starting_price > 0),
    minimum_increment BIGINT NOT NULL CHECK (minimum_increment > 0),
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ NOT NULL,
    highest_bid BIGINT,
    leading_bidder_id UUID REFERENCES users(id),
    winner_id UUID REFERENCES users(id),
    status VARCHAR(20) NOT NULL DEFAULT 'UPCOMING'
        CHECK (status IN ('UPCOMING', 'LIVE', 'FINALIZING', 'CLOSED')),
    version BIGINT NOT NULL DEFAULT 0,
    last_processed_sequence BIGINT NOT NULL DEFAULT 0,

    CHECK (end_time > start_time),
    CHECK (highest_bid IS NULL OR highest_bid >= starting_price)
);

-- 3. Bid requests: durable record of every admitted request.
CREATE TABLE bid_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    auction_id UUID NOT NULL REFERENCES auctions(id),
    user_id UUID NOT NULL REFERENCES users(id),
    idempotency_key UUID NOT NULL,
    sequence_number BIGINT NOT NULL UNIQUE,
    amount BIGINT NOT NULL CHECK (amount > 0),
    admitted_at TIMESTAMPTZ NOT NULL,
    confirm_self_outbid BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED')),
    rejection_reason VARCHAR(100),
    processed_at TIMESTAMPTZ,

    UNIQUE (user_id, idempotency_key)
);

-- 4. Bids: only successfully accepted bids are stored here.
CREATE TABLE bids (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL UNIQUE REFERENCES bid_requests(id),
    auction_id UUID NOT NULL REFERENCES auctions(id),
    user_id UUID NOT NULL REFERENCES users(id),
    amount BIGINT NOT NULL CHECK (amount > 0),
    sequence_number BIGINT NOT NULL UNIQUE,
    admitted_at TIMESTAMPTZ NOT NULL
);

-- Indexes for recovery, idempotency lookups and bid history.
CREATE INDEX idx_bid_requests_pending
    ON bid_requests(status, sequence_number);

CREATE INDEX idx_bids_auction_history
    ON bids(auction_id, sequence_number DESC);

CREATE INDEX idx_bids_auction_user
    ON bids(auction_id, user_id);
