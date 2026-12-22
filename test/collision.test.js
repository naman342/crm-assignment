const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { ObjectId } = require("mongodb");

const { createBulkMoveJob } = require("../src/jobService");
const { moveOpportunity } = require("../src/services/opportunityService");
const { deriveStatus } = require("../src/deriveStatus");
const {
  setupTestDb,
  cleanupTestDb,
  seedOpportunities
} = require("./fixture");

const CHUNK = 500;

const TERMINAL_STATUSES = ["completed", "partial", "failed"];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function startWorker(dbName) {
  return spawn(process.execPath, ["src/worker.js"], {
    env: {
      ...process.env,
      MONGODB_URI:
        process.env.MONGODB_URI ||
        "mongodb://127.0.0.1:27017/?replicaSet=rs0",
      DB_NAME: dbName,
      CRASH_AFTER_CHUNKS: "0",
      LEASE_MS: "10000"
    },
    stdio: "inherit"
  });
}

async function stopWorker(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const exited = new Promise(resolve => child.once("exit", resolve));

  child.kill("SIGKILL");

  await Promise.race([exited, sleep(5000)]);
}

async function waitFor(description, predicate, timeout = 180000) {
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const value = await predicate();

    if (value) {
      return value;
    }

    await sleep(25);
  }

  throw new Error(`Timed out waiting for ${description}`);
}

async function waitForTerminalJob(db, jobId) {
  return waitFor("the job to finish", async () => {
    const current = await db.collection("bulk_jobs").findOne({ _id: jobId });

    return current && TERMINAL_STATUSES.includes(current.status)
      ? current
      : null;
  });
}

async function countResults(db, jobId) {
  return db.collection("bulk_job_results").countDocuments({ jobId });
}

test("deriveStatus returns correct status for each stage", () => {
  assert.equal(deriveStatus({ closedKind: "won" }), "won");
  assert.equal(deriveStatus({ closedKind: "lost" }), "lost");
  assert.equal(deriveStatus({}), "open");
});

test("manual moves against a running bulk job", { timeout: 300000 }, async (t) => {
  const fixtures = [];

  t.after(async () => {
    for (const fixture of fixtures) {
      await cleanupTestDb(fixture.client, fixture.dbName);
    }
  });

  async function newFixture(count) {
    const fixture = await setupTestDb();

    fixtures.push(fixture);

    const seeded = await seedOpportunities(
      fixture.db,
      fixture.workspaceId,
      fixture.pipelineId,
      count
    );

    assert.ok(
      seeded.length > CHUNK,
      "the fixture must span more than one chunk, or there is no read-to-write window to race"
    );

    return { fixture, seeded };
  }

  await t.test(
    "a manual move inside the read-to-write window is skipped, not failed",
    async () => {
      const { fixture, seeded } = await newFixture(1200);
      const { db, dbName, workspaceId, pipelineId } = fixture;
      const victim = seeded[CHUNK * 2 - 1];

      const created = await createBulkMoveJob(db, {
        workspaceId,
        pipelineId,
        filters: { stageId: "qualified" },
        targetStageId: "won",
        idempotencyKey: "collision-window-1"
      });

      assert.equal(created.total, seeded.length);

      const jobs = db.collection("bulk_jobs");
      const worker = startWorker(dbName);

      try {
        await waitFor("the worker to be inside the second chunk", async () => {
          const processed = await countResults(db, created.jobId);

          return processed >= CHUNK + 50 ? processed : null;
        });

        const processedAtMove = await countResults(db, created.jobId);

        assert.ok(
          processedAtMove < CHUNK * 2 - 1,
          `missed the window (already at ${processedAtMove} of ${seeded.length}); raise the fixture size`
        );

        const duringMove = await jobs.findOne({ _id: created.jobId });

        assert.equal(
          duringMove.status,
          "running",
          "the job must still be in flight when the human edits"
        );

        const moved = await moveOpportunity(
          db,
          workspaceId,
          victim._id,
          "lost"
        );

        assert.equal(moved.stageId, "lost");
        assert.equal(moved.status, "lost");

        const finished = await waitForTerminalJob(db, created.jobId);

        assert.equal(finished.status, "completed");
        assert.equal(
          finished.failed,
          0,
          "a human edit is not a job failure"
        );
        assert.equal(
          finished.skipped,
          1,
          "the raced record must be counted as skipped"
        );
        assert.equal(finished.processed, seeded.length);

        const after = await db.collection("opportunities").findOne({
          _id: victim._id
        });

        assert.equal(
          after.stageId,
          "lost",
          "the job must not overwrite the human's stage"
        );
        assert.equal(after.status, "lost");
        assert.equal(
          after.version,
          2,
          "the record must have been written once, by the human"
        );

        const victimResults = await db
          .collection("bulk_job_results")
          .find({ jobId: created.jobId, opportunityId: victim._id })
          .toArray();

        assert.equal(victimResults.length, 1);
        assert.equal(
          victimResults[0].outcome,
          "skipped",
          "the guard must record the collision as a skip"
        );

        assert.equal(
          await db.collection("transitions").countDocuments({
            opportunityId: victim._id,
            jobId: { $exists: true }
          }),
          0,
          "the job must not record a transition for a record it did not move"
        );

        assert.equal(
          await db.collection("transitions").countDocuments({
            opportunityId: victim._id,
            jobId: { $exists: false }
          }),
          1,
          "the human's transition must be the only one"
        );

        assert.equal(
          await db.collection("transitions").countDocuments({
            jobId: created.jobId
          }),
          finished.succeeded,
          "the job must write exactly one transition per record it moved"
        );
      } finally {
        await stopWorker(worker);
      }
    }
  );

  await t.test(
    "a record already in the target stage is skipped, not failed",
    async () => {
      const fixture = await setupTestDb();

      fixtures.push(fixture);

      const { db, dbName, workspaceId, pipelineId } = fixture;

      const seeded = await seedOpportunities(db, workspaceId, pipelineId, 6);

      // One owner for all six, so the filter still matches the record that is
      // already in the target stage. A stage filter could not: it would exclude
      // that record before the worker ever saw it.
      const ownerId = new ObjectId();

      await db
        .collection("opportunities")
        .updateMany({ workspaceId, pipelineId }, { $set: { ownerId } });

      const alreadyThere = seeded[seeded.length - 1];

      await moveOpportunity(db, workspaceId, alreadyThere._id, "won");

      const created = await createBulkMoveJob(db, {
        workspaceId,
        pipelineId,
        filters: { ownerId },
        targetStageId: "won",
        idempotencyKey: "collision-skip-1"
      });

      assert.equal(
        created.total,
        6,
        "the owner filter still matches the record already in the target stage"
      );

      const worker = startWorker(dbName);

      try {
        const finished = await waitForTerminalJob(db, created.jobId);

        assert.equal(finished.status, "completed");
        assert.equal(finished.succeeded, 5);
        assert.equal(
          finished.skipped,
          1,
          "the record already in the target stage must be skipped"
        );
        assert.equal(finished.failed, 0);
        assert.equal(finished.processed, 6);

        const after = await db.collection("opportunities").findOne({
          _id: alreadyThere._id
        });

        assert.equal(after.stageId, "won");
        assert.equal(
          after.version,
          2,
          "a skipped record must not be written by the job"
        );
      } finally {
        await stopWorker(worker);
      }
    }
  );

  await t.test(
    "a record that leaves the filter before the job reads it is left alone",
    async () => {
      const { fixture, seeded } = await newFixture(1200);
      const { db, dbName, workspaceId, pipelineId } = fixture;

      // Live set, not a snapshot: this record is moved out of the filter before
      // the worker starts, so the job never reads it and never writes a row for
      // it. The job still completes, because completion is defined by the cursor
      // being exhausted, not by processed reaching total.
      const escaped = seeded[seeded.length - 1];

      await moveOpportunity(db, workspaceId, escaped._id, "lost");

      const created = await createBulkMoveJob(db, {
        workspaceId,
        pipelineId,
        filters: { stageId: "qualified" },
        targetStageId: "won",
        idempotencyKey: "collision-live-set-1"
      });

      const worker = startWorker(dbName);

      try {
        const finished = await waitForTerminalJob(db, created.jobId);

        assert.equal(finished.status, "completed");
        assert.equal(finished.failed, 0);
        assert.equal(finished.processed, seeded.length - 1);
        assert.equal(finished.skipped, 0);

        assert.equal(
          await countResults(db, created.jobId),
          seeded.length - 1,
          "the job must have no result row for a record it never read"
        );

        const after = await db.collection("opportunities").findOne({
          _id: escaped._id
        });

        assert.equal(after.stageId, "lost");
        assert.equal(after.version, 2);
      } finally {
        await stopWorker(worker);
      }
    }
  );
});