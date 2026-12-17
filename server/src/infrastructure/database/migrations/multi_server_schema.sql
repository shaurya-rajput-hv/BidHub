-- BidHub multi-server schema. Run it on a new, empty database with `npm run db:setup`.
-- The app still uses 001_initial_schema.sql until PostgreSQL starts judging bids.
-- Money is stored in whole paise: 50000 is ₹500.00.

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'BIDDER' CHECK (role IN ('BIDDER', 'AUCTIONEER')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The current state of each auction. Every bid locks its auction's row.
CREATE TABLE auctions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  image_url TEXT,
  starting_price BIGINT NOT NULL CHECK (starting_price > 0),
  minimum_increment BIGINT NOT NULL CHECK (minimum_increment > 0),
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'UPCOMING'
    CHECK (status IN ('UPCOMING', 'LIVE', 'FINALIZING', 'CLOSED')),
  highest_bid BIGINT,
  leading_bidder_id UUID REFERENCES users(id),
  bid_count BIGINT NOT NULL DEFAULT 0,        -- how many bids were accepted
  winner_id UUID REFERENCES users(id),
  CHECK (end_time > start_time)
);

-- The history: accepted bids only. Rows are added and never changed.
CREATE TABLE bids (
  auction_id UUID NOT NULL REFERENCES auctions(id),
  bid_number BIGINT NOT NULL,                 -- 1, 2, 3... taken from bid_count
  user_id UUID NOT NULL REFERENCES users(id),
  amount BIGINT NOT NULL CHECK (amount > 0),
  received_at TIMESTAMPTZ NOT NULL,           -- when the bid arrived, not when it was judged
  PRIMARY KEY (auction_id, bid_number)
);

-- Which servers are running. Used only to close an auction safely.
CREATE TABLE servers (
  id UUID PRIMARY KEY,                        -- new on every start
  last_seen TIMESTAMPTZ NOT NULL,
  drained_auction_id UUID REFERENCES auctions(id)  -- holds no more on-time bids for it
);
