# Benchmarks

Every number below was measured on this machine with the commands shown. Anything not measured is marked as such.

## Hardware

| Component | Configuration |
|---|---|
| Machine | MacBook Air (Intel) |
| CPU | Intel Core i3-1000NG4, 2 cores at 1.1 GHz |
| RAM | 8 GB |
| OS | macOS |
| Node | v25.9.0 |
| MongoDB | 8.0.40, single-node replica set `rs0` |

A two-core, 1.1 GHz laptop, and every opportunity update here is a transaction. These are this machine's numbers, not server numbers.

## How it was run

```bash
TOTAL_OPPS=490000 SMALL_WORKSPACE_OPPS=2000 npm run seed

# Terminal 2
npm run start:api

# Terminal 3
npm run start:worker
```

- Primary workspace: `000000000000000000000001`
- Small workspaces: `000000000000000000000011` to `000000000000000000000015`

## 1. Seed: 500,000 documents

| Metric | Value |
|---|---:|
| Wall clock | 1 min 35 s |
| Documents per second | ~5,250 |
| Primary workspace | 490,000 |
| Five small workspaces | 10,000 (2,000 each) |
| Distinct stages | 12 |

Uneven stage distribution:

| Stage | Opportunities |
|---|---:|
| `new_lead` | 118,048 |
| `contacted` | 88,248 |
| `qualified` | 68,281 |
| `proposal` | 49,133 |
| `negotiation` | 39,359 |
| `legal` | 29,388 |
| `procurement` | 24,228 |
| `on_hold` | 19,728 |
| `pilot` | 19,529 |
| `renewal` | 14,800 |
| `closed_lost` | 9,658 |
| `closed_won` | 9,600 |
| **Total** | **490,000** |

## 2. Bulk move

| Metric | Value |
|---|---:|
| Matched at submit | 48,209 |
| Wall clock | 49 min 25 s |
| Records per second | 16.26 |
| Succeeded / skipped / failed | 48,209 / 0 / 0 |
| Status | completed |

Each record is its own transaction with about nine round trips, so throughput is bound by round-trip latency, not by the database. That is the trade for per-record attribution of skips and a replay that is a no-op. One transaction per chunk, or a `bulkWrite` of guarded updates, is the fix.

A second, smaller run of 4,591 records ran at 15.18 records per second.

## 3. Interactive latency during the bulk run

`node probe.js`, 10 requests per second for 60 seconds, 600 requests per row, full response read.

The probe reads `new_lead`, which the job is not writing.

| Scenario | p50 | p95 | p99 |
|---|---:|---:|---:|
| Idle | 81.2 ms | 334.1 ms | 926.4 ms |
| During the bulk run | 79.5 ms | 877.1 ms | 2,306.5 ms |

The median does not move; the tail grows about 2.6x at p95 and 2.5x at p99.

The worker is a second process on the same two cores and the same disk, so the job does not starve interactive reads, but it does lengthen the slow end. That is the honest version of "interactive requests stay fast".

The list query itself is covered by the `stage_recent` index on `{workspaceId, stageId, createdAt}`, so it is not a blocking sort over 118,048 documents.

## 4. Kill and resume

`CRASH_AFTER_CHUNKS=5` exits the worker after five checkpointed chunks. `LEASE_MS=5000` reduces the lease duration so the restart does not wait a minute for the dead worker's lease.

Crash command:

```bash
CRASH_AFTER_CHUNKS=5 LEASE_MS=5000 npm run start:worker
```

After the lease expired, restart the worker:

```bash
npm run start:worker
```

| Metric | Value |
|---|---:|
| Job size | 4,560 records |
| Committed before the kill | 2,500 (5 chunks) |
| Cursor saved | Yes, non-null at 2,500 |
| Status after the kill | Running, lease left to expire |
| Final status | Completed |
| Processed / succeeded / skipped / failed | 4,560 / 4,560 / 0 / 0 |
| `bulk_job_results` rows | 4,560 |
| Transitions for the job | 4,560 |
| Duplicate transitions | 0 |

The last three rows are the proof, not the wall clock. A resume that finishes fast but writes two transitions for one record is broken.

## 5. Automated tests

Command:

```bash
npm test
```

| Metric | Value |
|---|---:|
| Tests | 10 |
| Passed | 10 |
| Failed | 0 |
| Skipped | 0 |
| Duration | 180.58 s |

**Covered scenarios:**

- Bulk job idempotency.
- Concurrent-edit collision inside a chunk's read-to-write window.
- Already-at-target skip.
- Live-set filtering.
- Worker crash and resume.
- Filter matching and status derivation.

## Not measured

- A second worker process, so no throughput number for concurrency.
- A single move of 500,000 records.
- The list endpoint once one stage holds more than 100,000 documents.
- Interactive latency during a run in a different workspace.