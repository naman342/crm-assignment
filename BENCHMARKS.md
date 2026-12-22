Benchmarks
Every number below is mine to fill in. Each one has the command that produces it and a blank. Nothing here is copied from another machine.

Hardware
CPU	TBD
RAM	TBD
Disk	TBD
OS / kernel	TBD
Node version	TBD (node -v)
MongoDB version	TBD (mongod --version)
Topology	single node replica set rs0, local, no auth
Seed	TOTAL_OPPS=490000 SMALL_WORKSPACE_OPPS=2000 npm run seed
State it exactly. A reviewer will try to reproduce these numbers, and the hardware is the first thing that explains a difference.

How everything was run
Three terminals on the same machine, nothing else running.

npm run create:indexes
TOTAL_OPPS=490000 SMALL_WORKSPACE_OPPS=2000 npm run seed
npm run start:api          # terminal 2
npm run start:worker       # terminal 3
The primary workspace is 000000000000000000000001. The small workspaces are 000000000000000000000011 to 000000000000000000000015.

1. Seed time, 490,000 opportunities
Measures: how long the seed takes, and that the dataset matches the brief.

time TOTAL_OPPS=490000 SMALL_WORKSPACE_OPPS=2000 npm run seed
Metric	Value
Wall clock	TBD
Documents per second	TBD
Opportunities in the primary workspace	TBD
Opportunities across the five small workspaces	TBD
Distinct stages used in the primary workspace	TBD (expect 12)
Verify the distribution once, so the "uneven across 12 stages" claim is not just a claim:

mongosh "mongodb://127.0.0.1:27017/crm_assignment?replicaSet=rs0" --quiet --eval '
db.opportunities.aggregate([
  {$match: {workspaceId: ObjectId("000000000000000000000001")}},
  {$group: {_id: "$stageId", n: {$sum: 1}}},
  {$sort: {n: -1}}
]).toArray()'
2. Bulk move of about 49,000
Measures: total wall clock and sustained throughput for one real move.

proposal holds 10 percent of 490,000, so it sits just under the 50,000 cap. Re-seed before every run, because the move changes the set.

time curl -s -X POST http://localhost:3000/opportunities/bulk-update \
  -H "X-Workspace-Id: 000000000000000000000001" \
  -H "Idempotency-Key: bench-run-1" \
  -H "Content-Type: application/json" \
  -d '{"filters":{"stageId":"proposal"},"targetStageId":"negotiation"}'
Poll until the status is terminal, timing from the POST to the moment you first see it:

while :; do
  curl -s -H "X-Workspace-Id: 000000000000000000000001" \
    http://localhost:3000/opportunities/bulk-jobs/<jobId>
  sleep 1
done
Metric	Value
Matched at submit (total)	TBD (expect about 49,000)
Wall clock, POST to terminal status	TBD
Records per second (succeeded / seconds)	TBD
succeeded / skipped / failed	TBD
Status	TBD (expect completed)
Check the work landed, not just the counters:

mongosh "mongodb://127.0.0.1:27017/crm_assignment?replicaSet=rs0" --quiet --eval '
const jobId = ObjectId("<jobId>");
print("in target stage:", db.opportunities.countDocuments({
  workspaceId: ObjectId("000000000000000000000001"), stageId: "negotiation"
}));
print("transitions for job:", db.transitions.countDocuments({jobId}));
print("duplicate transitions:", db.transitions.aggregate([
  {$match: {jobId}},
  {$group: {_id: "$opportunityId", n: {$sum: 1}}},
  {$match: {n: {$gt: 1}}},
  {$count: "dupes"}
]).toArray());'
3. Interactive latency during the bulk run
Measures: whether the job starves interactive requests in the same workspace, and whether it touches other workspaces.

The probe is one endpoint, 10 requests per second, full response read:

// probe.js - node probe.js <workspaceId> <seconds>
async function main() {
  const ws = process.argv[2];
  const seconds = Number(process.argv[3] || 30);
  const url = "http://localhost:3000/opportunities?stageId=qualified&page=1&limit=20";

  const samples = [];
  const started = Date.now();

  while (Date.now() - started < seconds * 1000) {
    const t0 = performance.now();
    const res = await fetch(url, { headers: { "X-Workspace-Id": ws } });
    await res.text();
    samples.push(performance.now() - t0);
    await new Promise(r => setTimeout(r, 100));
  }

  samples.sort((a, b) => a - b);
  const at = p => samples[Math.min(samples.length - 1, Math.ceil(p * samples.length) - 1)];

  console.log(JSON.stringify({
    n: samples.length,
    p50: at(0.5).toFixed(1),
    p95: at(0.95).toFixed(1),
    p99: at(0.99).toFixed(1),
    max: samples[samples.length - 1].toFixed(1)
  }));
}

main();
p95 and p99 come from the sorted sample array at index ceil(p * n) - 1. Sample size and request rate are stated per row, because a p99 over 300 samples is one data point.

Scenario	Command	p50	p95	p99	samples
Idle, same workspace	node probe.js 000000000000000000000001 30	TBD	TBD	TBD	TBD
During the bulk run, same workspace	start the probe, then submit the job	TBD	TBD	TBD	TBD
During the bulk run, different workspace	node probe.js 000000000000000000000011 30	TBD	TBD	TBD	TBD
The probe reads qualified, which the job is not writing. Say so: it measures scheduling and IO contention, not row-level contention on the rows being moved.

If you want the adversarial number too, point the probe at negotiation during the run and label it that way.

4. Kill and resume
Measures: that a killed worker's job finishes correctly, and how long recovery takes.

CRASH_AFTER_CHUNKS=5 makes the worker exit after five checkpointed chunks, which is 2,500 of the 50,000 records.

CRASH_AFTER_CHUNKS=5 LEASE_MS=5000 npm run start:worker
Then restart without the hook. The restart cannot claim the job until the dead worker's lease expires, so LEASE_MS is 5 seconds on purpose. With the default 60 seconds the recovery looks stuck for a minute.

LEASE_MS=5000 npm run start:worker
Metric	Value
Records committed before the kill (processed)	TBD (expect 2,500)
Cursor saved	TBD (expect a non-null ObjectId)
Status after the kill	TBD (expect running)
Seconds from restart to terminal status	TBD
Final status	TBD (expect completed)
processed / succeeded / skipped / failed	TBD
Opportunities in the target stage at the end	TBD (expect equal to total)
Transitions for the job	TBD (expect equal to succeeded)
Duplicate transitions per opportunity	TBD (expect 0)
The last four rows are the proof, not the wall clock. A resume that finishes fast but writes two transitions for one record is broken.

What I did not measure
TBD, and it should be honest. Candidates: throughput with more than one worker process, behaviour at 500,000 records in a single move, and the list endpoint's p95 once one stage holds more than 100,000 documents.