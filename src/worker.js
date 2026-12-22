
require("dotenv").config();
const { deriveStatus } = require("./deriveStatus");

const { connectDB } = require("./db");
const { ObjectId } = require("mongodb");
const { randomUUID } = require("crypto");
const { buildOpportunityFilter } = require("./opportunityFilters");

const CHUNK = 500;
const POLL_INTERVAL = 2000;
const PACE_MS = 25;
const LEASE_MS = 60_000;

const WORKER_ID = randomUUID();
const SYSTEM_USER_ID = new ObjectId("00000000000000000000006e");

const busyWorkspaces = new Set();

const CRASH_AFTER_CHUNKS = Number(
  process.env.CRASH_AFTER_CHUNKS || 0
);

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function leaseLostError() {
  const error = new Error("Worker lease lost");
  error.code = "WORKER_LEASE_LOST";
  return error;
}

async function refreshLease(jobs, jobId) {
  const now = new Date();

  const result = await jobs.updateOne(
    {
      _id: jobId,
      workerId: WORKER_ID,
      status: "running",
      leaseExpiresAt: { $gt: now }
    },
    {
      $set: {
        heartbeatAt: now,
        leaseExpiresAt: new Date(now.getTime() + LEASE_MS)
      }
    }
  );

  if (result.matchedCount === 0) {
    throw leaseLostError();
  }
}

async function acquireLeaseInTransaction(
  jobs,
  jobId,
  session,
  now
) {
  const result = await jobs.updateOne(
    {
      _id: jobId,
      workerId: WORKER_ID,
      status: "running",
      leaseExpiresAt: { $gt: now }
    },
    {
      $set: {
        heartbeatAt: now,
        leaseExpiresAt: new Date(now.getTime() + LEASE_MS)
      }
    },
    { session }
  );

  if (result.matchedCount === 0) {
    throw leaseLostError();
  }
}

async function reconcileCounters(db, job) {
  const results = db.collection("bulk_job_results");

  const summary = await results.aggregate([
    { $match: { jobId: job._id } },
    {
      $group: {
        _id: "$outcome",
        count: { $sum: 1 }
      }
    }
  ]).toArray();

  const counters = {
    processed: 0,
    succeeded: 0,
    skipped: 0,
    failed: 0
  };

  for (const item of summary) {
    counters.processed += item.count;

    if (item._id === "succeeded") counters.succeeded = item.count;
    if (item._id === "skipped") counters.skipped = item.count;
    if (item._id === "failed") counters.failed = item.count;
  }

  const update = await db.collection("bulk_jobs").updateOne(
    {
      _id: job._id,
      workerId: WORKER_ID,
      status: "running"
    },
    { $set: counters }
  );

  if (update.matchedCount === 0) {
    throw leaseLostError();
  }

  return counters;
}

async function recordFailure(db, job, opportunityId, error) {
  const session = db.client.startSession();

  try {
    await session.withTransaction(async () => {
      const now = new Date();

      await acquireLeaseInTransaction(
        db.collection("bulk_jobs"),
        job._id,
        session,
        now
      );

      await db.collection("bulk_job_results").updateOne(
        {
          jobId: job._id,
          opportunityId
        },
        {
          $setOnInsert: {
            jobId: job._id,
            workspaceId: job.workspaceId,
            opportunityId,
            outcome: "failed",
            message: error.message,
            createdAt: now
          }
        },
        {
          upsert: true,
          session
        }
      );

      await db.collection("bulk_jobs").updateOne(
        {
          _id: job._id,
          workerId: WORKER_ID,
          status: "running"
        },
        {
          $push: {
            errors: {
              $each: [{
                opportunityId,
                message: error.message,
                at: now
              }],
              $slice: -100
            }
          }
        },
        { session }
      );
    });
  } finally {
    await session.endSession();
  }
}

async function processJob(db, job) {
  let chunksProcessed = 0;

  const jobs = db.collection("bulk_jobs");
  const opportunities = db.collection("opportunities");
  const transitions = db.collection("transitions");
  const results = db.collection("bulk_job_results");

  try {
    console.log(`Processing job: ${job._id}`);

    const pipeline = await db.collection("pipelines").findOne({
      _id: job.pipelineId,
      workspaceId: job.workspaceId
    });

    if (!pipeline) {
      throw new Error("Pipeline not found");
    }

    const targetStage = pipeline.stages.find(
      stage => stage.id === job.targetStageId
    );

    if (!targetStage) {
      throw new Error("Invalid target stage");
    }

    const query = buildOpportunityFilter(
      job.filters,
      job.workspaceId,
      job.pipelineId
    );

    let lastId = job.cursor ?? null;
    let cursorExhausted = false;

    // Always rebuild counters from durable results.
    await reconcileCounters(db, job);

    while (true) {
      const batchQuery = lastId
        ? { ...query, _id: { $gt: lastId } }
        : query;

      const batch = await opportunities
        .find(batchQuery)
        .sort({ _id: 1 })
        .hint("chunk_scan_any_filter")
        .limit(CHUNK)
        .toArray();

      if (batch.length === 0) {
        cursorExhausted = true;
        break;
      }

      for (const doc of batch) {
        await refreshLease(jobs, job._id);

        const existingResult = await results.findOne({
          jobId: job._id,
          opportunityId: doc._id
        });

        if (existingResult) {
          continue;
        }

        const session = db.client.startSession();

        try {
          await session.withTransaction(async () => {
            const now = new Date();

            // Fence every transaction using the current worker lease.
            await acquireLeaseInTransaction(
              jobs,
              job._id,
              session,
              now
            );

            const existing = await results.findOne(
              {
                jobId: job._id,
                opportunityId: doc._id
              },
              { session }
            );

            if (existing) {
              return;
            }

            const current = await opportunities.findOne(
              {
                _id: doc._id,
                workspaceId: job.workspaceId
              },
              { session }
            );

            if (
              !current ||
              current.stageId !== doc.stageId ||
              current.version !== doc.version
            ) {
              await results.insertOne(
                {
                  jobId: job._id,
                  workspaceId: job.workspaceId,
                  opportunityId: doc._id,
                  outcome: "skipped",
                  createdAt: now
                },
                { session }
              );

              return;
            }

            if (current.stageId === targetStage.id) {
              await results.insertOne(
                {
                  jobId: job._id,
                  workspaceId: job.workspaceId,
                  opportunityId: doc._id,
                  outcome: "skipped",
                  createdAt: now
                },
                { session }
              );

              return;
            }

            const update = await opportunities.updateOne(
              {
                _id: doc._id,
                workspaceId: job.workspaceId,
                stageId: current.stageId,
                version: current.version
              },
              {
                $set: {
                  stageId: targetStage.id,
                  stageOrder: targetStage.order,
                  status: deriveStatus(targetStage),
                  updatedAt: now
                },
                $inc: { version: 1 }
              },
              { session }
            );

            if (update.modifiedCount === 0) {
              await results.insertOne(
                {
                  jobId: job._id,
                  workspaceId: job.workspaceId,
                  opportunityId: doc._id,
                  outcome: "skipped",
                  createdAt: now
                },
                { session }
              );

              return;
            }

            await transitions.insertOne(
              {
                workspaceId: job.workspaceId,
                pipelineId: job.pipelineId,
                opportunityId: doc._id,
                fromStageId: current.stageId,
                toStageId: targetStage.id,
                changedBy: SYSTEM_USER_ID,
                changedAt: now,
                jobId: job._id
              },
              { session }
            );

            await results.insertOne(
              {
                jobId: job._id,
                workspaceId: job.workspaceId,
                opportunityId: doc._id,
                outcome: "succeeded",
                createdAt: now
              },
              { session }
            );
          });
        } catch (error) {
          if (error.code === "WORKER_LEASE_LOST") {
            throw error;
          }

          await recordFailure(db, job, doc._id, error);

          console.error(
            `Failed opportunity ${doc._id}:`,
            error.message
          );
        } finally {
          await session.endSession();
        }
      }

      // Save cursor only after the entire chunk is processed.
      lastId = batch[batch.length - 1]._id;

      const counters = await reconcileCounters(db, job);
      const now = new Date();

      const checkpoint = await jobs.updateOne(
        {
          _id: job._id,
          workerId: WORKER_ID,
          status: "running",
          leaseExpiresAt: { $gt: now }
        },
        {
          $set: {
            cursor: lastId,
            processed: counters.processed,
            succeeded: counters.succeeded,
            skipped: counters.skipped,
            failed: counters.failed,
            heartbeatAt: now,
            leaseExpiresAt: new Date(now.getTime() + LEASE_MS)
          }
        }
      );

      if (checkpoint.matchedCount === 0) {
        throw leaseLostError();
      }

      chunksProcessed++;

      // Crash simulation AFTER checkpoint is persisted.
      if (
        CRASH_AFTER_CHUNKS > 0 &&
        chunksProcessed >= CRASH_AFTER_CHUNKS
      ) {
        console.error(
          "Simulating worker crash after checkpoint"
        );

        process.exit(1);
      }

      await sleep(PACE_MS);
    }

    const counters = await reconcileCounters(db, job);

    const fresh = await jobs.findOne({
      _id: job._id,
      workerId: WORKER_ID,
      status: "running"
    });

    if (!fresh) {
      throw leaseLostError();
    }

    const complete = cursorExhausted;

    const status =
      !complete || counters.failed > 0
        ? "partial"
        : "completed";

    const finishedAt = new Date();

    const finalUpdate = await jobs.updateOne(
      {
        _id: job._id,
        workerId: WORKER_ID,
        status: "running",
        leaseExpiresAt: { $gt: finishedAt }
      },
      {
        $set: {
          status,
          processed: counters.processed,
          succeeded: counters.succeeded,
          skipped: counters.skipped,
          failed: counters.failed,
          finishedAt,
          completedAt: finishedAt,
          heartbeatAt: finishedAt,
          leaseExpiresAt: null,
          workerId: null
        }
      }
    );

    if (finalUpdate.matchedCount === 0) {
      throw leaseLostError();
    }

    console.log(`Job finished: ${job._id}, status: ${status}`);

  } catch (error) {
    console.error(`Job ${job._id} failed:`, error.message);

    await jobs.updateOne(
      {
        _id: job._id,
        workerId: WORKER_ID,
        status: "running"
      },
      {
        $set: {
          status: "failed",
          error: error.message,
          finishedAt: new Date(),
          completedAt: new Date(),
          heartbeatAt: new Date(),
          leaseExpiresAt: null,
          workerId: null
        }
      }
    );
  }
}

async function startWorker() {
  try {
    const db = await connectDB();
    const jobs = db.collection("bulk_jobs");

    console.log(`Worker started: ${WORKER_ID}`);

    while (true) {
      try {
        const busyIds = [...busyWorkspaces].map(
          id => new ObjectId(id)
        );

        const now = new Date();

        const job = await jobs.findOneAndUpdate(
          {
            status: { $in: ["queued", "running"] },
            workspaceId: { $nin: busyIds },
            $or: [
              { leaseExpiresAt: null },
              { leaseExpiresAt: { $lt: now } },
              { leaseExpiresAt: { $exists: false } }
            ]
          },
          [
            {
              $set: {
                status: "running",
                workerId: WORKER_ID,
                heartbeatAt: now,
                leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
                startedAt: {
                  $ifNull: ["$startedAt", now]
                }
              }
            }
          ],
          {
            sort: { createdAt: 1 },
            returnDocument: "after"
          }
        );

        if (!job) {
          await sleep(POLL_INTERVAL);
          continue;
        }

        const workspaceKey = job.workspaceId.toString();

        if (busyWorkspaces.has(workspaceKey)) {
          await sleep(POLL_INTERVAL);
          continue;
        }

        busyWorkspaces.add(workspaceKey);

        try {
          await processJob(db, job);
        } finally {
          busyWorkspaces.delete(workspaceKey);
        }

      } catch (error) {
        console.error("Worker error:", error.message);
        await sleep(POLL_INTERVAL);
      }
    }
  } catch (error) {
    console.error("Worker failed to start:", error);
    process.exit(1);
  }
}

startWorker();
