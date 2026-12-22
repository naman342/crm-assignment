const { isDeepStrictEqual } = require("node:util");
const { buildOpportunityFilter } = require("./opportunityFilters");

async function createBulkMoveJob(db, request) {
  const {
    workspaceId,
    pipelineId,
    filters,
    targetStageId,  
    idempotencyKey
  } = request;
  if (!idempotencyKey) {
    throw new Error("Idempotency-Key header is required");
  }
  const existingJob = await db.collection("bulk_jobs").findOne({
    workspaceId,
    idempotencyKey
  });
  
  if (existingJob) {
    if (
        existingJob.pipelineId.toString() !== pipelineId.toString() ||
        existingJob.targetStageId !== targetStageId ||
        !isDeepStrictEqual(existingJob.filters, filters)
      ) {
        throw new Error("Idempotency key already used with different request");
      }
    return {
      jobId: existingJob._id,
      status: existingJob.status,
      total: existingJob.total
    };
  }
  // Build opportunity selection query

  const query = buildOpportunityFilter(
    filters,
    workspaceId,
    pipelineId
  );

  // Count matching opportunities
  const total = await db.collection("opportunities")
    .countDocuments(query);

  // Assignment limit: maximum 50,000
  if (total > 50000) {
    throw new Error("Cannot move more than 50,000 opportunities");
  }

  // Create background job
  const job = {
    workspaceId,
    pipelineId,
    status: "queued",
    filters,
    targetStageId,
    idempotencyKey,
    total,
    processed: 0,
    succeeded: 0,
    failed: 0,
    createdAt: new Date(),
    startedAt: null,
    completedAt: null,
    cursor: null,
    heartbeatAt: null,
    leaseExpiresAt: null,
    skipped: 0,
    mode: "live",
    errors: []
  };

  let result;

try {
  result = await db.collection("bulk_jobs").insertOne(job);
} catch (error) {
  if (error.code !== 11000) {
    throw error;
  }

  const duplicateJob = await db.collection("bulk_jobs").findOne({
    workspaceId,
    idempotencyKey
  });

  if (!duplicateJob) {
    throw error;
  }

  if (
    duplicateJob.pipelineId.toString() !== pipelineId.toString() ||
    duplicateJob.targetStageId !== targetStageId ||
    !isDeepStrictEqual(duplicateJob.filters, filters)
  ) {
    throw new Error("Idempotency key already used with different request");
  }

  return {
    jobId: duplicateJob._id,
    status: duplicateJob.status,
    total: duplicateJob.total
  };
}

  return {
    jobId: result.insertedId,
    status: "queued",
    total
  };
}

module.exports = { createBulkMoveJob };