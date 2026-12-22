# Benchmarks

Every number here was measured on my machine with the commands shown. Nothing is copied from another machine. Anything not measured is explicitly marked as not measured.

## Hardware and environment

| Component | Configuration |
|---|---|
| Machine | MacBook Air (Intel) |
| CPU | Intel Core i3-1000NG4, 2 cores at 1.1 GHz |
| RAM | 8 GB (8589934592 bytes) |
| Disk | Internal SSD, same disk as the database |
| OS | macOS 15.7.9 |
| Kernel | 24.6.0 |
| Node.js | v25.9.0 |
| npm | 11.12.1 |
| MongoDB | 8.0.40 |
| Topology | Single-node replica set `rs0`, local, no authentication |

This matters when interpreting throughput: the benchmarks ran on a two-core, 1.1 GHz laptop with 8 GB of RAM. Every opportunity update in the bulk worker uses its own transaction. These numbers describe this machine, not expected performance on server hardware.

## How everything was run

Three terminals on the same machine:

```bash
npm run create:indexes
TOTAL_OPPS=490000 SMALL_WORKSPACE_OPPS=2000 npm run seed

# Terminal 2
npm run start:api

# Terminal 3
npm run start:worker
```

Primary workspace: `000000000000000000000001`

Small workspaces: `000000000000000000000011` through `000000000000000000000015`.

## 1. Seed: 490,000 opportunities

**Measures:** seed duration and whether the resulting dataset matches the required size.

```bash
time TOTAL_OPPS=490000 SMALL_WORKSPACE_OPPS=2000 npm run seed
```

| Metric | Value |
|---|---:|
| Wall-clock time | 1 min 35.18 s |
| Documents per second | ~5,253 |
| Opportunities in primary workspace | 490,000 |
| Opportunities across five small workspaces | 10,000 (2,000 each) |
| Total opportunities | 500,000 |
| Distinct stages in primary workspace | 12 |

The seed completed successfully. The measured process CPU time was 5.95 seconds user time and 0.92 seconds system time. CPU time is reported separately from wall-clock time; no claim is made that the remaining time was entirely CPU or database time.

### Primary workspace stage distribution

This distribution verifies that opportunities are unevenly distributed across the 12 stages.

| Stage | Opportunities |
|---|---:|
| new_lead | 118,048 |
| contacted | 88,248 |
| qualified | 68,281 |
| proposal | 49,133 |
| negotiation | 39,359 |
| legal | 29,388 |
| procurement | 24,228 |
| on_hold | 19,728 |
| pilot | 19,529 |
| renewal | 14,800 |
| closed_lost | 9,658 |
| closed_won | 9,600 |
| **Total** | **490,000** |

## 2. Bulk move benchmarks

**Measures:** wall-clock duration and sustained throughput for real bulk moves.

### Run 1: proposal to negotiation

The initial stage distribution contained 49,133 proposal opportunities. Additional status and value filters narrowed the actual job to 48,209 records.

Command used:

```bash
time curl -sS -X POST http://localhost:3000/opportunities/bulk-update \
  -H "Content-Type: application/json" \
  -H "X-Workspace-Id: 000000000000000000000001" \
  -H "Idempotency-Key: benchmark-proposal-to-negotiation-20261222" \
  -d '{
    "filters": {
      "stageId": "proposal",
      "status": "open",
      "minValue": 1000000,
      "maxValue": 49999781
    },
    "targetStageId": "negotiation"
  }'
```

Job ID: `6b2a5be8eb5dd55b4bb449fd`

| Metric | Value |
|---|---:|
| Matched records | 48,209 |
| Wall-clock time (submit to completion) | 49 min 25.425 s |
| Records per second | 16.26 |
| Succeeded | 48,209 |
| Skipped | 0 |
| Failed | 0 |
| Final status | completed |
| Success rate | 100% |

### Run 2: contacted to qualified

A second, smaller workload used an owner filter.

| Filter | Value |
|---|---|
| Workspace | Primary workspace |
| Source stage | contacted |
| Status | open |
| Owner ID | `000000000000000000000068` |
| Target stage | qualified |

Job ID: `6b2a6cc92359500085534679`

| Metric | Value |
|---|---:|
| Matched records | 4,591 |
| Wall-clock time | 5 min 2.395 s |
| Records per second | 15.18 |
| Succeeded | 4,591 |
| Skipped | 0 |
| Failed | 0 |
| Final status | completed |

The worker performs each opportunity update in its own transaction. This provides per-record outcomes and supports safe retries, idempotency, and concurrent-edit handling. The measured throughput is the trade-off observed on this laptop. Transaction batching or guarded bulk writes could improve throughput, but would need to preserve those correctness guarantees and be benchmarked separately.

## 3. Interactive latency during a bulk run

**Measures:** whether a bulk job affects interactive list requests in the same workspace.

The probe sends requests sequentially, waits for the full response body, and records request latency.

```js
// probe.js - node probe.js <workspaceId> <seconds>
const ws = process.argv[2];
const seconds = Number(process.argv[3] || 30);
const url = "http://localhost:3000/opportunities?stageId=new_lead&page=1&limit=20";

async function main() {
  const samples = [];
  const started = Date.now();

  while (Date.now() - started < seconds * 1000) {
    const t0 = performance.now();
    const res = await fetch(url, {
      headers: { "X-Workspace-Id": ws }
    });
    await res.text();
    samples.push(performance.now() - t0);
    await new Promise((r) => setTimeout(r, 100));
  }

  samples.sort((a, b) => a - b);
  const at = (p) =>
    samples[Math.min(samples.length - 1, Math.ceil(p * samples.length) - 1)];

  console.log(JSON.stringify({
    n: samples.length,
    p50: at(0.5).toFixed(1),
    p95: at(0.95).toFixed(1),
    p99: at(0.99).toFixed(1),
    max: samples[samples.length - 1].toFixed(1)
  }));
}

main();
```

The probe was run at approximately 10 requests per second for 60 seconds in each measured scenario.

| Scenario | p50 | p95 | p99 | Samples |
|---|---:|---:|---:|---:|
| Idle, same