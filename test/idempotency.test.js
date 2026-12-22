const test = require("node:test");
const assert = require("node:assert/strict");

const { createBulkMoveJob } = require("../src/jobService");
const {
  setupTestDb,
  cleanupTestDb,
  seedOpportunities
} = require("./fixture");

test("bulk job idempotency", async (t) => {
  const fixture = await setupTestDb();
  const { client, db, workspaceId, pipelineId } = fixture;

  t.after(async () => cleanupTestDb(client, fixture.dbName));

  await seedOpportunities(db, workspaceId, pipelineId, 3);

  const request = {
    workspaceId,
    pipelineId,
    filters: { stageId: "qualified" },
    targetStageId: "won",
    idempotencyKey: "idem-test-1"
  };

  const first = await createBulkMoveJob(db, request);
  const duplicate = await createBulkMoveJob(db, request);

  assert.equal(first.jobId.toString(), duplicate.jobId.toString());
  assert.equal(first.total, 3);
  assert.equal(duplicate.total, 3);

  assert.equal(
    await db.collection("bulk_jobs").countDocuments({ workspaceId }),
    1
  );

  await assert.rejects(
    createBulkMoveJob(db, {
      ...request,
      targetStageId: "lost"
    }),
    /Idempotency key already used with different request/
  );

  const second = await createBulkMoveJob(db, {
    ...request,
    idempotencyKey: "idem-test-2"
  });

  assert.notEqual(first.jobId.toString(), second.jobId.toString());

  assert.equal(
    await db.collection("bulk_jobs").countDocuments({ workspaceId }),
    2
  );
});