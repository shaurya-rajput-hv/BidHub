-- BidHub schema. Run it on a new, empty database with `npm run db:setup`.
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
-- Times are whole milliseconds, like the arrival times from Nginx.
CREATE TABLE auctions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  image_url TEXT,
  starting_price BIGINT NOT NULL CHECK (starting_price > 0),
  minimum_increment BIGINT NOT NULL CHECK (minimum_increment > 0),
  start_time TIMESTAMPTZ(3) NOT NULL,
  end_time TIMESTAMPTZ(3) NOT NULL,
  status TEXT NOT NULL DEFAULT 'UPCOMING'
    CHECK (status IN ('UPCOMING', 'LIVE', 'FINALIZING', 'CLOSED', 'VOID')),
  highest_bid BIGINT,
  leading_bidder_id UUID REFERENCES users(id),
  leading_bidder_number INTEGER,
  leading_received_at TIMESTAMPTZ(3),         -- when the leading bid arrived
  bid_count BIGINT NOT NULL DEFAULT 0,        -- how many bids were accepted
  version BIGINT NOT NULL DEFAULT 0,          -- rises when the price or the leader changes
  winner_id UUID REFERENCES users(id),
  nginx_identity TEXT,                        -- which Nginx took the bids; a new one means a restart
  end_proven BOOLEAN NOT NULL DEFAULT false,  -- Nginx was seen working across the end
  void_reason TEXT,
  CHECK (end_time > start_time)
);

-- Who may bid. Numbers are given in the order of registering: 1, 2, 3...
CREATE TABLE participants (
  auction_id UUID NOT NULL REFERENCES auctions(id),
  user_id UUID NOT NULL REFERENCES users(id),
  bidder_number INTEGER NOT NULL,
  PRIMARY KEY (auction_id, user_id),
  UNIQUE (auction_id, bidder_number)
);

-- The history: accepted bids only. Rows are added and never removed.
CREATE TABLE bids (
  auction_id UUID NOT NULL REFERENCES auctions(id),
  bid_number BIGINT NOT NULL,                 -- 1, 2, 3... taken from bid_count
  user_id UUID NOT NULL REFERENCES users(id),
  bid_id UUID NOT NULL,                       -- made by the browser, the same on every resend
  amount BIGINT NOT NULL CHECK (amount > 0),
  received_at TIMESTAMPTZ(3) NOT NULL,        -- when the bid arrived, not when it was judged
  PRIMARY KEY (auction_id, bid_number),
  UNIQUE (user_id, bid_id)
);

-- Give a user a bidder number, or return the one they have. Null means that the
-- auction is over or does not exist. It has its own lock, so it never holds up bids.
CREATE FUNCTION register_bidder(p_auction UUID, p_user UUID) RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
  my_number INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_auction::text, 0));

  SELECT bidder_number INTO my_number FROM participants
  WHERE auction_id = p_auction AND user_id = p_user;
  IF FOUND THEN RETURN my_number; END IF;

  INSERT INTO participants (auction_id, user_id, bidder_number)
  SELECT a.id, p_user,
    (SELECT COALESCE(max(bidder_number), 0) + 1 FROM participants WHERE auction_id = a.id)
  FROM auctions a
  WHERE a.id = p_auction AND a.status IN ('UPCOMING', 'LIVE')
    AND a.end_time > clock_timestamp()
  RETURNING bidder_number INTO my_number;

  RETURN my_number;
END $$;

-- Judge, save and announce one bid. This is the only place that accepts a bid.
--
-- The winner is the highest amount, then the earliest arrival, then the lowest
-- bidder number. Amounts go in whole steps, so the order of judging never matters.
-- The row lock makes every bid see the result of the one before it.
CREATE FUNCTION judge_bid(
  p_auction UUID, p_user UUID, p_bid_id UUID, p_amount BIGINT, p_received_at TIMESTAMPTZ
) RETURNS JSON
LANGUAGE plpgsql AS $$
DECLARE
  a auctions%ROWTYPE;
  saved bids%ROWTYPE;
  my_number INTEGER;
  refusal TEXT;
  is_new BOOLEAN := false;
  leads BOOLEAN := false;
  news JSON;
BEGIN
  SELECT * INTO a FROM auctions WHERE id = p_auction FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Auction % does not exist.', p_auction; END IF;

  SELECT * INTO saved FROM bids WHERE user_id = p_user AND bid_id = p_bid_id;
  SELECT bidder_number INTO my_number FROM participants
  WHERE auction_id = p_auction AND user_id = p_user;

  IF saved.bid_id IS NOT NULL THEN
    -- A copy of a saved bid. It stays accepted, and only an earlier time matters.
    IF saved.amount <> p_amount OR saved.auction_id <> p_auction THEN
      refusal := 'BID_ID_REUSED';
    ELSIF p_received_at < saved.received_at AND p_received_at >= a.start_time
      AND a.status NOT IN ('CLOSED', 'VOID')
    THEN
      UPDATE bids SET received_at = p_received_at
      WHERE auction_id = saved.auction_id AND bid_number = saved.bid_number;
      leads := p_amount = a.highest_bid
        AND (p_received_at, my_number) < (a.leading_received_at, a.leading_bidder_number);
    END IF;
  ELSIF a.status IN ('CLOSED', 'VOID') THEN refusal := 'AUCTION_CLOSED';
  ELSIF p_received_at < a.start_time THEN refusal := 'TOO_EARLY';
  ELSIF p_received_at >= a.end_time THEN refusal := 'TOO_LATE';
  ELSIF my_number IS NULL THEN refusal := 'NOT_REGISTERED';
  ELSIF p_amount < a.starting_price THEN refusal := 'BID_TOO_LOW';
  ELSIF (p_amount - a.starting_price) % a.minimum_increment <> 0 THEN refusal := 'NOT_ON_STEP';
  ELSIF a.highest_bid IS NULL OR p_amount > a.highest_bid
    OR (p_amount = a.highest_bid
      AND (p_received_at, my_number) < (a.leading_received_at, a.leading_bidder_number))
  THEN
    is_new := true;
    leads := true;
  ELSE refusal := 'BID_TOO_LOW';
  END IF;

  IF leads THEN
    UPDATE auctions SET
      highest_bid = p_amount,
      leading_bidder_id = p_user,
      leading_bidder_number = my_number,
      leading_received_at = p_received_at,
      bid_count = bid_count + is_new::int,
      version = version + 1
    WHERE id = p_auction
    RETURNING * INTO a;

    IF is_new THEN
      INSERT INTO bids (auction_id, bid_number, user_id, bid_id, amount, received_at)
      VALUES (p_auction, a.bid_count, p_user, p_bid_id, p_amount, p_received_at);
    END IF;

    news := json_build_object(
      'type', 'bid',
      'auctionId', a.id,
      'version', a.version,
      'bidCount', a.bid_count,
      'isNew', is_new,
      'bidId', p_bid_id,
      'receivedAt', p_received_at,
      'highestBid', a.highest_bid,
      'minimumNextBid', a.highest_bid + a.minimum_increment,
      'leadingBidder', (
        SELECT json_build_object('id', id, 'name', name, 'number', my_number)
        FROM users WHERE id = p_user
      )
    );
    PERFORM pg_notify('auction_events', news::text);
  END IF;

  RETURN json_build_object(
    'status', CASE WHEN refusal IS NULL THEN 'ACCEPTED' ELSE 'REJECTED' END,
    'reason', refusal,
    'highestBid', a.highest_bid,
    'minimumNextBid', COALESCE(a.highest_bid + a.minimum_increment, a.starting_price),
    'leadingBidderId', a.leading_bidder_id,
    'bidCount', a.bid_count,
    'news', news
  );
END $$;
