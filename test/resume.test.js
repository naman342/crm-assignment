const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");

const { createBulkMoveJob } = require("../src/jobService");
const {
  setupTestDb,
  cleanupTestDb,
  seedOpportunities
} = require("./fixture");

function waitForExit(child, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Worker process timed out"));
    }, timeout);

    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });

    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function startWorker(dbName, crashAfterChunks) {
  return spawn(process.execPath, ["src/worker.js"], {
    env: {
      ...process.env,
      MONGODB_URI:
        process.env.MONGODB_URI ||
        "mongodb://127.0.0.1:27017/?replicaSet=rs0",
      DB_NAME: dbName,
      CRASH_AFTER_CHUNKS: String(crashAfterChunks),
      LEASE_MS: "60000"
    },
    stdio: "inherit"
  });
}

test("worker resumes a job from its saved checkpoint", async (t) => {
  const fixture = await setupTestDb();
  const { client, db, dbName, workspaceId, pipelineId } = fixture;

  let worker;

  t.after(async () => {
    if (worker && worker.exitCode === null) {
      worker.kill("SIGKILL");
    }

    await cleanupTestDb(client, dbName);
  });

  await seedOpportunities(db, workspaceId, pipelineId, 600);

  const request = {
    workspaceId,
    pipelineId,
    filters: { stageId: "qualified" },
    targetStageId: "won",
    idempotencyKey: "resume-test-1"
  };

  await createBulkMoveJob(db, request);

  const jobs = db.collection("bulk_jobs");
  const job = await jobs.findOne({
    workspaceId,
    idempotencyKey: request.idempotencyKey
  });

  assert.ok(job);

  // First worker crashes after saving its first chunk.
  worker = startWorker(dbName, 1);

  const firstExit = await waitForExit(worker);
  worker = null;

  assert.equal(firstExit.code, 1);

  const checkpointedJob = await jobs.findOne({ _id: job._id });

  assert.equal(checkpointedJob.status, "running");
  assert.ok(checkpointedJob.cursor);
  assert.equal(checkpointedJob.processed, 500);

  const firstResults = await db.collection("bulk_job_results")
    .countDocuments({ jobId: job._id });

  assert.equal(firstResults, 500);

  // Expire the previous worker lease so another worker can acquire it.
  await jobs.updateOne(
    { _id: job._id },
    { $set: { leaseExpiresAt: new Date(Date.now() - 1000) } }
  );

  // Second worker resumes from the saved cursor.
  worker = startWorker(dbName, 0);

  let completedJob;

  const deadline = Date.now() + 60000;

  while (Date.now() < deadline) {
    completedJob = await jobs.findOne({ _id: job._id });

    if (
      completedJob &&
      ["completed", "partial", "failed"].includes(completedJob.status)
    ) {
      break;
    }

    await sleep(200);
  }

  assert.ok(completedJob);
  assert.equal(completedJob.status, "completed");
  assert.equal(completedJob.processed, 600);
  assert.equal(completedJob.succeeded, 600);
  assert.equal(completedJob.failed, 0);

  const finalResults = await db.collection("bulk_job_results")
    .countDocuments({ jobId: job._id });

  assert.equal(finalResults, 600);

  const movedCount = await db.collection("opportunities")
    .countDocuments({
      workspaceId,
      pipelineId,
      stageId: "won"
    });

  assert.equal(movedCount, 600);

  worker.kill("SIGTERM");
  await waitForExit(worker);
  worker = null;
});