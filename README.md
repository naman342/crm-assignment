# Bulk stage move

Opportunities live in a workspace and sit in one stage of a pipeline. This repo
implements the single-record path and, as the real exercise, a bulk move that moves
up to 50,000 matching opportunities to another stage in the background.

A submitted job returns immediately with a job handle. A separate worker does the work,
and the caller polls for progress read from committed state.

Design and trade-offs: [DESIGN.md](DESIGN.md). Measured numbers: [BENCHMARKS.md](BENCHMARKS.md).

## How this was built

- AI assistance: ChatGPT and Instinct,
- What they were used for: code review, finding bugs in the worker and the seed, and
  drafting this README, DESIGN.md and BENCHMARKS.md.
- Every change was read, run and verified by me, and the numbers in BENCHMARKS.md are
  measured on my machine.(specs mentioned at last)

## Prerequisites

- Node.js 20.19 or newer. The MongoDB driver refuses to load below that.
- MongoDB 7 installed, with `mongod` and `mongosh` on your PATH.
- A single-node replica set. Transactions are used by the manual move and by every
  record the worker writes, so a standalone `mongod` will not work.

Start it once, before anything else:

```
mkdir -p ./data
mongod --replSet rs0 --dbpath ./data --port 27017 --fork --logpath ./data/mongod.log
mongosh --eval 'rs.initiate()'
```

## One command

```
cp .env.example .env
npm install
npm run setup
```

`npm run setup` does all of this, in order:

1. Reads `.env` and connects using `MONGODB_URI` and `DB_NAME`.
2. Checks that MongoDB is a writable replica-set primary.
3. Creates the indexes.
4. Seeds the small dataset: 1,200 opportunities in the primary workspace, 2,000 in each of five others.
5. Runs the test suite.
6. Starts the API on port 3000 and the worker, and stops both on Ctrl+C.

Setup reseeds the primary workspace with the small dataset. If you have already seeded
490,000, run the seed again afterwards.


## Step by step

For the full dataset, or if you want each piece separately:

```
cp .env.example .env
npm install
npm run create:indexes
npm run seed              # 490,000 in the primary workspace, 2,000 in each of five others
npm run start:api         # terminal 2, port 3000
npm run start:worker      # terminal 3
```

For a quick dataset instead of the full one: `TOTAL_OPPS=1200 npm run seed`.

The worker is a separate process. Nothing in the API processes jobs, so a job stays
`queued` until a worker is running.

## Tests

```
npm test
```

The suite uses your `MONGODB_URI` and creates its own throwaway database per test file,
so it does not touch seeded data. It needs the same replica set as the app.

Covered: idempotent submission and replay, crash and resume, the manual-move collision
inside a chunk's read-to-write window, a skip for a record already in the target stage,
and the live-set case where a record leaves the filter before the job reads it.

## API

Every opportunity route needs the `X-Workspace-Id` header. There is no auth.

| Method | Path | Returns |
|---|---|---|
| GET | `/health` | 200, liveness |
| GET | `/opportunities?stageId=&page=&limit=` | 200, `{data, pagination}`; `stageId` is required |
| POST | `/opportunities` | 201, the created opportunity |
| POST | `/opportunities/:id/stage` | 200, the updated opportunity, and one transition row |
| POST | `/opportunities/bulk-update` | 202, `{jobId, status, total}`; needs `Idempotency-Key` |
| GET | `/opportunities/bulk-jobs/:jobId` | 200, `{status, total, processed, succeeded, skipped, failed, percent, heartbeatAt, leaseExpiresAt}` |

Create takes `{name, valueMinor, currency, stageId, ownerId}`. `status` is derived from
the target stage, so it is not accepted. The single move takes `{targetStageId}`.
The bulk move takes `{filters, targetStageId}`.

Bulk filter keys, all optional and ANDed: `stageId, ownerId, status, minValue, maxValue,
createdFrom, createdTo`.

## Example: move about 49,000

`proposal` holds 10 percent of 490,000, which is the largest single stage that stays
under the 50,000 cap.

```
JOB=$(curl -s -X POST http://localhost:3000/opportunities/bulk-update \
  -H "X-Workspace-Id: 000000000000000000000001" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"filters":{"stageId":"proposal"},"targetStageId":"negotiation"}' | jq -r .jobId)

curl -s -H "X-Workspace-Id: 000000000000000000000001" \
  http://localhost:3000/opportunities/bulk-jobs/$JOB
```

On the seeded 490,000, `new_lead`, `contacted` and `qualified` each hold more than
50,000 opportunities, so a stage-only filter on any of them is refused with a 400.
Narrow it with `ownerId`, `status` or a value range.

Reusing an `Idempotency-Key` with a different filter returns 409. Use a fresh key per intent.

## Seeded ids

- Primary workspace `000000000000000000000001`, pipeline `000000000000000000000002`.
- Small workspaces `000000000000000000000011` to `000000000000000000000015`.
- 12 stages: `new_lead, contacted, qualified, proposal, negotiation, legal, procurement,
  pilot, on_hold, renewal, closed_won, closed_lost`.
- 20 owners, `000000000000000000000064` through `000000000000000000000077`.

## Configuration

See `.env.example`. Every variable has a default in code except `MONGODB_URI`.

## What is not implemented

- No authentication, no UI, no board or rollup views. Out of scope in the brief.
- No cancel endpoint. A running job can only be stopped by taking it out of `running`.
- Snapshot mode is not implemented. The job runs on the live filter set.
- No per-workspace concurrency cap. Isolation is one job at a time plus chunk pacing.
- No CI and no deployment.

## Benchmark Environment

All benchmark measurements were performed on the following machine:

| Component | Specification |
|---|---|
| Machine | Apple MacBook Air (MacBookAir9,1) |
| Processor | Dual-Core Intel Core i3 |
| Memory | 8 GB RAM |
| Operating System | macOS 15.7.9 (24G830) |
| Node.js | v25.9.0 |
| npm | 11.12.1 |
| MongoDB | 8.0.40 |
| Storage | PCI-Express SSD |

Benchmark results are specific to this hardware and software environment. Performance may vary on machines with different CPU, memory, storage, operating system, or database configurations.