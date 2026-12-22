# Design

## What this is

One hard operation: move up to 50,000 opportunities to a new stage in the background, safely, while people keep editing the same records. Part 1 exists so the bulk move has somewhere to run.

## Data

`workspaces` is the tenant; every query carries `workspaceId`. `pipelines` holds stages inline as `{id, name, order, closedKind}`. `opportunities` carries `stageId`, a denormalised `stageOrder` and a `version`. `transitions` is one row per stage change. `bulk_jobs` is the handle; `bulk_job_results` stores one row per record handled.

Money is an integer in minor units, and status is derived from the target stage by one shared function, so it cannot drift.

## Claim

Everything the caller sees lives in one `bulk_jobs` document. The worker claims a job with one atomic `findOneAndUpdate` on a job that is queued or whose lease has expired, setting `workerId` and a fresh lease in the same write.

Two workers cannot hold the same job. A dead worker needs no cleanup, and every subsequent worker write is fenced by `workerId` and lease validity.

## Chunk

The cursor is the last `_id` in the fully processed chunk. Each chunk reads up to 500 records after it, sorted by `_id`. The cursor advances only after the entire chunk has been processed.

`chunk_scan` and `chunk_scan_any_filter` both end in `_id`, supporting the sorted chunk scan.

## One record

One transaction per record: fence on the lease, check the result ledger, re-read the opportunity, guard on `stageId` and `version`, update the opportunity, write the transition, and write the result row.

This deliberately uses multiple round trips so a skip is attributable and a replay is a no-op.

## Guard

A record is skipped when its `stageId` or `version` differs from what the chunk read saw.

An edit inside the read-to-write window wins; an edit before the chunk read is part of the live set and moves with the job. A skip is never a failure.

## Replay and counters

`bulk_job_results` is unique on `{jobId, opportunityId}`, so records already present in the ledger are not processed again during a replay.

Counters are rebuilt from result rows after every chunk, rather than incremented. This prevents a restart from losing or double-counting results.

## Idempotency and the cap

The `Idempotency-Key` is stored on the job and unique per workspace. The same key with the same request returns the existing job; the same key with a different request returns a `409`.

`countDocuments` runs at submission. Requests matching more than 50,000 opportunities are refused with a `400`, keeping the accepted job's initial total within the assignment limit.

## Statuses

`queued`, `running`, `completed`, `partial`, `failed`.

A lost lease is not a failure: the job stays running until another worker takes it. `heartbeatAt` helps distinguish a slow job from a potentially stuck one.

## Live, not a snapshot

A record that leaves the filter before the cursor reaches it is never read, so `processed` can finish below `total`.

Completion occurs when the cursor runs out of matching records. A job can therefore say completed at 99 percent and be correct.

## Isolation.

One job at a time, 500 records a chunk, 25 ms between chunks. That is pacing, not a cap: two worker processes could run two jobs in the same workspace. A real cap needs the claim to be per workspace.

## Known limits. 

Counters re-aggregate every result row after every chunk, so the work grows with the square of the chunk count and that falls over first at 500,000. One transaction per record costs nine round trips. transitions becomes the largest collection. One worker is the ceiling. Result rows are never cleaned up.`