# BidHub

BidHub is a single-auction bidding application built with React, Express, Socket.IO, and PostgreSQL. It separates **admission** (durably recording an eligible request) from **adjudication** (deciding whether that request changes the leading bid). HTTP `202 Accepted` confirms admission only.

## Architecture

The backend is a modular monolith with one admission sequencer and one bid processor. PostgreSQL owns durable state; the in-memory FIFO schedules work. The browser submits commands over HTTP, polls the shared auction snapshot, and receives private bid outcomes over an authenticated socket.

| Component | Responsibility |
|---|---|
| [Client pages](./client/src/pages) and [session context](./client/src/context/AuthContext.tsx) | Render login and auction views, restore the session, and correlate submissions with their outcomes. |
| [HTTP application](./server/src/app.ts) and [server entry point](./server/src/server.ts) | Mount routes and middleware, initialize recovery, and start the processor, scheduler, and socket server. |
| [Auth](./server/src/modules/auth) | Verify credentials, issue JWT cookies, and expose session endpoints. |
| [Auction](./server/src/modules/auction) | Serve the shared snapshot and coordinate lifecycle transitions. |
| [Bids](./server/src/modules/bids) | Validate input, assign sequence numbers, persist requests, and commit decisions. |
| [Infrastructure](./server/src/infrastructure) | Provide pooled database connections, the bounded queue, and socket delivery. |

```mermaid
flowchart LR
    Browser["React client"]
    subgraph Backend["Node.js process"]
        HTTP["Express routes"]
        Admission["Bid admission"]
        Queue["In-memory FIFO"]
        Worker["Single bid processor"]
        Clock["Lifecycle scheduler"]
        Socket["Socket.IO rooms"]
    end
    DB[("PostgreSQL")]
    Browser -->|"HTTP: login, snapshot, submit"| HTTP
    HTTP -->|"Session and snapshot reads"| DB
    HTTP --> Admission
    Admission -->|"Persist pending requests"| DB
    Admission -->|"Enqueue persisted requests"| Queue
    Queue --> Worker
    Worker -->|"Commit decisions"| DB
    Worker -->|"Committed outcomes"| Socket
    Clock -->|"Transition auction state"| DB
    Clock -->|"Lifecycle events"| Socket
    Socket -->|"Private result over WebSocket"| Browser
```

## Bidder user stories

```mermaid
flowchart TD
    Bidder["Authenticated bidder"]
    Bidder --> View["I want to see the current price and minimum bid"]
    View --> Snapshot["Read the shared auction snapshot"]
    Bidder --> Place["I want to place an offer while bidding is open"]
    Place --> Outcome["See my accepted or rejected result"]
    Bidder --> Retry["I want to retry when the response is lost"]
    Retry --> Same["Reuse the same key and payload without creating another bid"]
    Bidder --> Raise["I want to raise my own leading bid"]
    Raise --> Confirm["Explicitly confirm the self-outbid"]
    Bidder --> Close["I want to know who led at close"]
    Close --> Final["See the closed state, final price and leader after pending work drains"]
```

## Configuration

| Setting | Scope | Behavior |
|---|---|---|
| `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Server | Required PostgreSQL connection settings. `DB_PORT` defaults to 5432. |
| `JWT_SECRET`, `JWT_EXPIRES_IN` | Server | Signing secret is required. Token lifetime defaults to one day. |
| `PORT` | Server | HTTP and Socket.IO share a listener; default 3000. |
| `VITE_API_URL` | Browser | HTTP API base; defaults to `http://localhost:3000`. Socket.IO connects to its origin. |

The regular API permits credentialed HTTP requests from `http://localhost:5173`. Startup requires an existing auction row; the [user seed](./server/src/infrastructure/database/seed.ts) does not create auctions. V1 has no registration or auction-creation endpoint.

## Storage model

Schema: [initial PostgreSQL migration](./server/src/infrastructure/database/migrations/001_initial_schema.sql).

| Table | Meaning and constraints |
|---|---|
| `users` | UUID identity, unique email, name and bcrypt password hash. The bidder identity comes from authentication, not a submitted user ID. |
| `auctions` | Opening price, increment, time window, lifecycle status, current leader/highest bid, final winner, version and last processed sequence. This is the shared aggregate, not the complete history. |
| `bid_requests` | Durable admission ledger: bidder, auction, integer amount, confirmation flag, retry key, server admission time, unique sequence, status, reason and processing time. Unique `(user_id, idempotency_key)` prevents duplicate logical requests. |
| `bids` | Accepted bids only; unique request ID and unique sequence. Rejected attempts remain auditable in the request ledger without inflating public history. |

Prices are integer **paise**: ₹101.25 becomes 10125. Requests must carry a positive JavaScript safe integer. PostgreSQL uses BIGINT and the validator uses BigInt for comparison/addition; some wire values are strings and the snapshot converts prices to numbers. This avoids floating-point increments in the worker, not arbitrary precision throughout the UI. The schema indexes pending requests by status/sequence, retries by bidder/key, and auction history by auction/sequence.

Three identifiers answer different questions: the **idempotency key** identifies one client intent across retries; the **request ID** correlates HTTP with a private outcome; the **sequence number** orders distinct admitted requests. The auction **version** advances only for accepted bids, whereas **last_processed_sequence** advances for both accepted and rejected requests.

## HTTP and authentication

| Route | Contract |
|---|---|
| `GET /health` | Runs a database probe; 200 when connected, 503 on failure. |
| `POST /auth/login` | Email/password. Normalizes email, verifies bcrypt hash, returns public user fields and sets a signed JWT in an HttpOnly cookie. Invalid credentials return 401. |
| `GET /auth/me`, `POST /auth/logout` | Protected. The former returns user ID, not the full profile; the latter clears the cookie. |
| `GET /auction` | Public API, although the browser route is guarded. Returns the single auction, description/image, status, price (opening price if no bids), leader, next minimum, server/end time, remaining milliseconds, and accepted history newest first. Missing auction: 404. |
| `POST /bids` | Protected. Send `{amount, idempotencyKey, confirmSelfOutbid}`. Confirmation defaults to false. Returns a request record on new admission or identical retry. |

[Session context](./client/src/context/AuthContext.tsx) checks the cookie via HTTP on startup. The [route guard](./client/src/components/layout/ProtectedRoute.tsx) waits for that check before redirecting. The [API wrapper](./client/src/services/api.ts) sends credentials and translates non-success HTTP responses into errors. The HttpOnly cookie lets the browser authenticate HTTP and socket handshakes without exposing the token to frontend JS. Local cookie settings use SameSite=Lax and non-secure HTTP; these are local development settings, not production HTTPS settings. Logout clears the browser cookie; it does not implement server-side token revocation.

## Bid processing

```mermaid
sequenceDiagram
    actor B as Bidder browser
    participant A as API and admission
    participant D as PostgreSQL
    participant Q as FIFO
    participant W as Worker
    participant S as Socket.IO
    B->>A: POST /bids with amount, key and confirmation
    A->>A: Authenticate, validate and serialize admission checks
    alt Identical retry of an admitted request
        A-->>B: 200 existing request (possibly still pending)
    else Eligible new request
        A->>A: Assign sequence and buffer for flush
        A->>D: Insert batch of PENDING requests
        D-->>A: Persisted request IDs
        A->>Q: Enqueue persisted batch
        par HTTP acknowledgment
            A-->>B: 202 with request ID
        and Asynchronous decision
            W->>Q: Peek oldest batch
            W->>D: Read auction and requests in sequence order
            W->>W: Validate each bid against updated working state
            W->>D: Commit decisions, accepted history and auction state
            W->>S: Emit newly committed outcomes
            S-->>B: Private bid:result with request ID
            W->>Q: Acknowledge batch
        end
    end
```

1. **Intent.** The [auction page](./client/src/pages/AuctionPage.tsx) converts rupees to paise, generates a UUID and asks for confirmation if its snapshot says the bidder already leads. Browser constraints help the user, but another bid may arrive before this one is processed.
2. **Admission.** After auth and [shape validation](./server/src/modules/bids/bid-request.validator.ts), the [admission service](./server/src/modules/bids/bid-admission.service.ts) captures server time on entry. A promise chain serializes deduplication, eligibility, capacity checks and assignment of the next sequence, including across asynchronous DB calls. It does **not** hold the chain waiting for that bidder's final outcome. A new request requires cached status LIVE and admission time in the half-open interval **[start, end)**.
3. **Persistence before acknowledgment.** A buffered request has a completion promise. A flush writes a group of PENDING rows in one parameterized INSERT, sorts returned rows by sequence, then enqueues the group all-or-none. Only then does it resolve the waiting HTTP handlers and wake the worker. RAM alone is never sufficient for a 202.
4. **Decision.** The [worker](./server/src/modules/bids/bid-processor.ts) peeks, rather than removes, a batch. In [one transaction](./server/src/modules/bids/bid-batch.service.ts) it loads the auction and durable requests in ascending sequence. The [validator](./server/src/modules/bids/bid-validator.ts) checks the opening price, or highest bid plus increment; too low gives `BID_TOO_LOW`. Next it checks whether the current leader is raising their own bid without confirmation; that gives `SELF_OUTBID_CONFIRMATION_REQUIRED`. An accepted bid immediately changes the transaction's working leader and price for the **next** request, even before commit.
5. **Commit and notify.** Accepted requests insert history rows; all new decisions update request status. The final working auction state, version and processing position commit with them. Only after commit does the worker publish outcomes and advance the queue head. A business rejection is an ordinary committed result, **not** a failed transaction that retries the whole batch.
6. **Display.** The submitting browser matches its request ID to its private result. An event can beat the HTTP response: the page temporarily buffers early results during submission, then matches the returned ID. Other bidders see the changed shared state on their next snapshot.

### Ordering concurrent submissions

There is no client-clock tie-breaker or largest-offer-first sort. Requests acquire order when they enter the single server's admission chain **after middleware**. Network scheduling can make the second human click arrive first. Suppose the minimum is ₹100, increment ₹1, and A and B both submit ₹100 with distinct keys. If A gets sequence 41 and B gets 42, both may get HTTP 202. The worker accepts A; B now needs ₹101 and is rejected. History gains one row, the version advances once and the processing position advances twice. If B had offered ₹101 it could also be accepted. The same rule applies across transaction boundaries.

### Retries, batching and overload

| Situation | Actual behavior |
|---|---|
| Same bidder/key, identical amount **and** confirmation | Look first in the in-flight flush and admission buffer. An overlapping retry follows the original completion. Otherwise query the durable ledger. Return HTTP 200 for the existing request without allocating a second sequence. It may still be PENDING. |
| Same bidder/key, different payload | HTTP 409; a changed bid intent needs a new key. Two different users may use the same key. After admission is initialized and healthy, duplicate lookup precedes auction-window and capacity checks, so an existing request can be retrieved after close. |
| Admission batch reaches **100** | Trigger a flush immediately if one is not already running. Otherwise flush partial batches on a **10 ms** timer. One flush at a time; remaining buffered work is scheduled for another flush. A full batch is **not** a full queue. The timer is not a latency guarantee. |
| Worker batch reaches **100** | Process at most 100 oldest entries, commit, acknowledge, repeat. It does not wait for 100 to accumulate. The queue uses an array plus a moving head and occasionally compacts it. |
| Capacity reaches **10,000** | Admission estimates unresolved work as durable PENDING count + buffered count + in-flight admission count. At or above the limit a **new** request gets 503 before sequence allocation. The FIFO separately checks whether the whole persisted batch fits. This bounds admitted work, not every incoming HTTP connection or promise waiting for admission. |
| Malformed / unauthorized / closed | Bad amount or UUID or non-boolean confirmation: 400. Missing/invalid credentials: 401. New request outside the window or while not LIVE: 409. Unexpected route errors: 500. A losing bid **after** admission is reported as a private rejected result, not an HTTP 409 retroactively. |

See [configured limits](./server/src/config/bid.config.ts), [FIFO](./server/src/infrastructure/queue/bid.queue.ts) and [repository queries](./server/src/modules/bids/bid.repository.ts). Batching amortizes inserts/commits at the cost of some waiting and a larger retry unit. The processor still performs per-request SQL writes: “batch of 100” does not mean every decision is one bulk SQL operation.

## Lifecycle and recovery

```mermaid
flowchart TD
    Admission{"Admission outcome"}
    Admission -->|"Malformed or unauthenticated"| Invalid["400 or 401: no admission"]
    Admission -->|"Conflicting retry or outside window"| Conflict["409: no new request"]
    Admission -->|"Capacity reached or admission blocked"| Busy["503: no new admission"]
    Admission -->|"Flush or enqueue fails"| Block["Block admission and fail outstanding buffered requests"]
    Block --> Restart["Restart: restore durable pending rows in sequence order"]
    Restart --> Worker["Process the queue head"]
    Admission -->|"Persisted and enqueued"| Worker
    Worker -->|"Too low or unconfirmed self-outbid"| Reject["Commit REJECTED; no bid history row"]
    Worker -->|"Transaction fails"| Backoff["Keep queue head; retry with backoff"]
    Backoff --> Worker
    Worker -->|"Valid offer"| Accept["Commit ACCEPTED and update leader"]
    Reject --> Notify["Publish private result after commit"]
    Accept --> Notify
    Notify -->|"Client misses event while pending"| Recover["Replay identical POST to read durable status"]
```

- **Lifecycle:** [the scheduler](./server/src/modules/auction/auction-scheduler.service.ts) checks about every second. UPCOMING becomes LIVE when due. At the deadline LIVE becomes FINALIZING. Admission itself also tests the exclusive end timestamp; a late scheduler tick is not a grace period. Closure coordinates with the admission chain, flushes outstanding buffered work, and checks every 500 ms until no durable request remains pending. Only then does it set CLOSED and copy the leader to the winner field (null if no accepted bids). Work admitted before the cutoff can finish afterward.
- **Worker failure:** rollback on transaction error, keep the queue head, retry from 100 ms with exponential backoff capped at 5 seconds. A sequence gap or contradictory durable status is treated as an error rather than silently skipped. This favors correctness over availability: a persistent bad batch can stop progress behind it.
- **Crash/restart:** before listening, [startup](./server/src/server.ts) selects the one auction, restores the maximum durable sequence and reloads PENDING rows in order. It refuses restoration above capacity. Buffered-only work is not durable and was not acknowledged. A committed request survives a lost response. If the worker encounters a previously committed sequence, it does not insert history or publish it as newly processed again.
- **Admission write/enqueue failure:** reject waiting completions and block further admission rather than proceed with uncertain ordering. Subsequent submissions get 503 while blocked; the original unexpected failure can be a 500. A restart can restore persisted pending rows. Database commit and socket publication are **not atomic**: a crash between them may lose a notification without losing the bid.

## Client synchronization

The client uses a snapshot for shared state and a request-specific event for private feedback. A leaderboard cannot determine whether an earlier request was rejected or briefly accepted and then outbid.

| Channel | Client behavior | Tradeoff |
|---|---|---|
| HTTP snapshot | [useAuction](./client/src/hooks/useAuction.ts) fetches on mount and schedules the next GET **two seconds after the previous one finishes**. No overlapping polls; cleanup cancels work. On failure it reports stale/unavailable updates and retries. The page renders up to ten recent bids. | Simple initial load and recovery after missed changes. Delay is polling interval **plus** request time. Every client repeatedly retrieves full history, even if nothing changed. The snapshot's auction row and history are separate reads, not a single repeatable-read transaction. |
| Socket.IO over WebSocket | While the auction page is mounted, an authenticated socket listens for `bid:result`. The server joins sockets to an auction room and a user-specific bidder room. The page correlates by request ID, not just by user. | Low-latency feedback without polling every user's private results continuously. Requires authentication, connection lifecycle and handling out-of-order delivery relative to HTTP. |
| Pending-result fallback | While an acknowledged submission is still pending, replay the **identical** POST about every three seconds to retrieve its durable status. Stop after the final result or unmount. | No extra status endpoint; safe because of deduplication. A dedicated authenticated status GET would express the read more clearly. The pending tracker is held in page memory, not restored across a full page reload. |

[Server event definitions](./server/src/infrastructure/sockets/socket-events.ts): `bid:result` goes to the bidder; `bid:outbid` goes to the displaced leader; `bid:accepted`, `auction:update`, `auction:status` and `auction:closed` go to the auction room. The minimal browser does **not** subscribe to all six. The [socket observer](./server/socket-test.ts) is a separate diagnostic client, not browser code.

**Alternative:** subscribe to public deltas too, fetch one initial snapshot, and resync after reconnect or a version gap. This removes much redundant polling and improves freshness at larger scale. It requires ordering the snapshot against events, deduplicating history and dealing with missed updates. Public events do not supply every display field (for example, the accepted event has a bidder ID, not their display name), and the current HTTP snapshot does not expose the version. Merely opening a socket would not solve these. Pure polling would be simpler still but delay personal feedback. The hybrid limits client reconciliation logic while keeping private feedback independent of the snapshot interval.

## Design decisions and limitations

- **One process, one auction, one writer.** A FIFO plus single worker makes order explainable without concurrent workers racing on the same price. A synchronous DB transaction per POST could return a final decision inline but would hold each HTTP request through lock contention and forgo batching. The current design instead exposes a two-stage result. Do not run multiple independent instances against the same auction: the admission chain, counters and queue are process-local, and the worker does not use a distributed lock.
- **Postgres plus a small in-memory queue instead of a separate broker.** Postgres already stores the recovery ledger and transactionally consistent outcomes. A broker partitioned by auction could support multiple auctions/workers, but introduces deployment, ownership and coordination between the broker and DB. Multi-auction support also needs explicit routing, per-auction ordering and revised uniqueness: V1 selects a single row and sequence uniqueness is global.
- **Durable state, best-effort notifications.** Idempotency protects recorded bid effects; it does not promise exactly-once network delivery. A transactional outbox with replay is an alternative if every event must be recoverable. A persistent session store is an alternative to signed cookies if immediate revocation is required.
- **Backpressure has a cost.** Per-request idempotency lookup and pending-count queries happen in the serialized admission path. A stalled database or slow head batch affects other bidders. Capacity protects the work queue, not end-to-end latency. At scale, measure this path and full-history polling before increasing limits.

## Load tests: bidding in the final second

These are local measurements, not production capacity ratings. The generator, API and PostgreSQL ran on the same host. Each trial used a fresh auction, unique bid keys and the unchanged [bid configuration](./server/src/config/bid.config.ts). HTTP 202 means durable admission, not necessarily a winning bid.

**Initial sweep:** 16 authenticated bidders shared up to 128 HTTP connections. The generator queued the entire burst about one second before close; that does not mean every request reached the server before close.

| Bids queued | Admitted (202) | Not admitted (409) | Time for 95% of responses from burst start |
|---:|---:|---:|---:|
| 100 | 100 | 0 | 116 ms |
| 200 | 200 | 0 | 126 ms |
| 500 | 500 | 0 | 232 ms |
| 1,000 | 1,000 | 0 | 347 ms |
| 5,000 | 3,326 | 1,674 | 1,218 ms |
| 10,000 | 3,155 | 6,845 | 1,891 ms |

**First observed miss: 5,000**, not an exact threshold. In a paired 5,000-bid check, all 5,000 were admitted with 30 seconds left. With one second left, 3,255 were admitted; 1,745 were still waiting for a client socket at cutoff, and 1,745 responses said the auction was not accepting bids. Neither run returned a capacity 503. The wait measured here was for an HTTP socket, not a PostgreSQL connection.

**Independent bidders:** 5,000 distinct identities submitted one bid each over pre-opened connections. Each cell with two counts shows the two completed trials in order. Timing columns show the range of trial p95s, in milliseconds **from burst start**, not per-stage durations. Send and entry include all requests; acknowledgement includes only 202s.

| Warm connections | Client sends before cutoff | Server entries before cutoff | Durable 202s | Admission rate | p95 send / entry | p95 acknowledgement |
|---:|---:|---:|---:|---:|---:|---:|
| 128 | 3,314 / 3,384 | 3,314 / 3,384 | 3,314 / 3,384 | 67.0% | 1,189–1,205 ms / 1,189–1,205 ms | 980–985 ms |
| 512 | 3,720 / 3,686 | 3,720 / 3,686 | 3,720 / 3,686 | 74.1% | 1,220 ms / 1,220 ms | 1,087–1,090 ms |
| 1,024 | 4,160 / 4,052 | 4,160 / 4,048 | 4,160 / 4,048 | 82.1% | 1,176–1,201 ms / 1,176–1,201 ms | 1,231–1,335 ms |

In all six completed trials, every bid entering admission before cutoff received a 202; the ledger counts matched, and all auctions closed with zero pending requests. A response *after* close was not a failure if entry was on time. Two other attempts stopped on a connection reset of undetermined origin and are excluded. More sockets improved delivery, but this experiment did not isolate maximum server throughput or prove database pool exhaustion.

## Scaling beyond one server

1. **Measure independent intake first.** Repeat the deadline test from a separate host with warmed connections per bidder. Track client send, server entry, durable acknowledgement and time to drain separately. Profile pool checkout, query execution and time waiting in the [admission chain](./server/src/modules/bids/bid-admission.service.ts) before tuning limits. If serialized reads dominate, batch idempotency lookups and replace the per-bid pending count with crash-recoverable, correctly reserved capacity accounting.
2. **Scale HTTP intake separately from bid decisions.** Load-balance stateless API servers, but route each auction to one authoritative ordering path. Do not deploy independent copies of V1 against the same auction. Define where trusted receipt time and ordering are assigned: broker arrival order need not match receipt order across API servers. Keep 202 tied to durable admission. If PostgreSQL remains the admission ledger, commit the bid and an outbox record together and relay from the outbox rather than separately writing to the DB and queue.
3. **Choose a broker according to the workload.** For a queue feeding one decision service, start with [Amazon SQS FIFO](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues-understanding-logic.html): group by auction ID, not bidder ID, and process each group in order. Prefer [Apache Kafka](https://kafka.apache.org/documentation/) when retained history, replay and independent consumers are requirements; key by auction ID and preserve partition order in the decision consumer. Both designs let different auctions progress in parallel and absorb bursts. Neither makes conflicting bids for **one hot auction** independently decidable; batch ordered decisions and benchmark that writer separately.
4. **Preserve correctness under backlog and retry.** Commit the idempotent bid outcome and auction update before deleting the SQS message or advancing the Kafka consumer offset. A crash between those actions must not apply a bid twice. Finalize only after intake is sealed and every eligible bid through the auction's closing sequence has a committed decision—not merely when the queue looks empty. Monitor oldest outstanding bid age and post-close drain time: a broker can absorb a spike, but sustained arrivals above processing capacity still grow the backlog.
