const { ObjectId } = require("mongodb");
const {
    listOpportunities,
    createOpportunity,
    moveOpportunity,
    fetchBulkJobProgress
  } = require("../services/opportunityService");
const { createBulkMoveJob } = require("../jobService");
async function getOpportunities(req, res) {
  try {
    const workspaceId = req.header("X-Workspace-Id");
    const { stageId, page = 1, limit = 20 } = req.query;

    if (!workspaceId || !stageId) {
      return res.status(400).json({
        message: "X-Workspace-Id header and stageId are required"
      });
    }

    if (!ObjectId.isValid(workspaceId)) {
      return res.status(400).json({
        message: "Invalid workspace ID"
      });
    }

    const pageNumber = Number(page);
    const pageSize = Number(limit);

    if (
      !Number.isInteger(pageNumber) ||
      !Number.isInteger(pageSize) ||
      pageNumber < 1 ||
      pageSize < 1
    ) {
      return res.status(400).json({
        message: "Page and limit must be positive integers"
      });
    }

    const result = await listOpportunities(
      req.db,
      new ObjectId(workspaceId),
      stageId,
      pageNumber,
      pageSize
    );

    return res.status(200).json(result);

  } catch (error) {
    console.error("Failed to list opportunities:", error);

    return res.status(500).json({
      message: "Failed to fetch opportunities"
    });
  }
}
async function postOpportunity(req, res) {
    try {
      const workspaceId = req.header("X-Workspace-Id");
  
      if (!workspaceId || !ObjectId.isValid(workspaceId)) {
        return res.status(400).json({
          message: "Valid X-Workspace-Id header is required"
        });
      }
  
      const {
        name,
        valueMinor,
        currency,
        status,
        stageId,
        ownerId
      } = req.body;
  
      if (
        !name ||
        valueMinor === undefined ||
        !currency ||
        !status ||
        !stageId ||
        !ownerId
      ) {
        return res.status(400).json({
          message: "All opportunity fields are required"
        });
      }
  
      if (!["open", "won", "lost", "abandoned"].includes(status)) {
        return res.status(400).json({
          message: "Invalid opportunity status"
        });
      }
  
      if (!Number.isInteger(valueMinor) || valueMinor < 0) {
        return res.status(400).json({
          message: "valueMinor must be a non-negative integer"
        });
      }
  
      if (!ObjectId.isValid(ownerId)) {
        return res.status(400).json({
          message: "Invalid ownerId"
        });
      }
  
      const workspaceObjectId = new ObjectId(workspaceId);
  
      const pipeline = await req.db.collection("pipelines").findOne({
        workspaceId: workspaceObjectId
      });
  
      if (!pipeline) {
        return res.status(404).json({
          message: "Pipeline not found"
        });
      }
  
      const stage = pipeline.stages.find(item => item.id === stageId);
  
      if (!stage) {
        return res.status(400).json({
          message: "Invalid stageId"
        });
      }
  
      const now = new Date();
  
      const opportunity = {
        workspaceId: workspaceObjectId,
        pipelineId: pipeline._id,
        name,
        valueMinor,
        currency,
        status,
        stageId: stage.id,
        stageOrder: stage.order,
        ownerId: new ObjectId(ownerId),
        version: 1,
        createdAt: now,
        updatedAt: now
      };
  
      const created = await createOpportunity(req.db, opportunity);
  
      return res.status(201).json(created);
  
    } catch (error) {
      console.error("Failed to create opportunity:", error);
  
      return res.status(500).json({
        message: "Failed to create opportunity"
      });
    }
}
async function moveOpportunityStage(req, res) {
    try {
      const workspaceId = req.header("X-Workspace-Id");
      const { id } = req.params;
      const { targetStageId } = req.body;
  
      if (!workspaceId || !ObjectId.isValid(workspaceId)) {
        return res.status(400).json({
          message: "Valid X-Workspace-Id header is required"
        });
      }
  
      if (!ObjectId.isValid(id)) {
        return res.status(400).json({
          message: "Invalid opportunity ID"
        });
      }
  
      if (!targetStageId) {
        return res.status(400).json({
          message: "targetStageId is required"
        });
      }
  
      const updated = await moveOpportunity(
        req.db,
        new ObjectId(workspaceId),
        id,
        targetStageId
      );
  
      return res.status(200).json(updated);
  
    } catch (error) {
      if (
        error.message === "Opportunity not found" ||
        error.message === "Pipeline not found"
      ) {
        return res.status(404).json({ message: error.message });
      }
  
      if (
        error.message === "Invalid target stage" ||
        error.message === "Opportunity is already in this stage"
      ) {
        return res.status(400).json({ message: error.message });
      }
  
      if (error.message === "Opportunity was modified by another request") {
        return res.status(409).json({ message: error.message });
      }
  
      console.error("Failed to move opportunity:", error);
  
      return res.status(500).json({
        message: "Failed to move opportunity"
      });
    }
}
async function bulkUpdateOpportunities(req, res) {
    try {
      const workspaceId = req.headers["x-workspace-id"];
      const { filters = {}, targetStageId } = req.body;
  
      if (!ObjectId.isValid(workspaceId)) {
        return res.status(400).json({ message: "Invalid workspace ID" });
      }
  
      if (!targetStageId || typeof targetStageId !== "string") {
        return res.status(400).json({ message: "targetStageId is required" });
      }
  
      if (!filters || typeof filters !== "object" || Array.isArray(filters)) {
        return res.status(400).json({ message: "Invalid filters" });
      }
  
      const workspaceObjectId = new ObjectId(workspaceId);
  
      const pipeline = await req.db.collection("pipelines").findOne({
        workspaceId: workspaceObjectId
      });
  
      if (!pipeline) {
        return res.status(404).json({ message: "Pipeline not found" });
      }
  
      const targetStage = pipeline.stages.find(
        stage => stage.id === targetStageId
      );
  
      if (!targetStage) {
        return res.status(400).json({ message: "Invalid target stage" });
      }
  
      const job = await createBulkMoveJob(req.db, {
        workspaceId: workspaceObjectId,
        pipelineId: pipeline._id,
        filters,
        targetStageId,
        idempotencyKey: req.header("Idempotency-Key")
      });
  
      return res.status(202).json(job);
    } catch (error) {
      console.error("Bulk update failed:", error);
      const statusCode = error.message.includes("Idempotency key")
      ? 409
      : 400;
    
        return res.status(statusCode).json({
            message: error.message
        });
      
    }
}
async function getBulkJobProgress(req, res) {
    try {
      const workspaceId = req.header("X-Workspace-Id");
      const { jobId } = req.params;
  
      if (!ObjectId.isValid(workspaceId) || !ObjectId.isValid(jobId)) {
        return res.status(400).json({ message: "Invalid workspaceId or jobId" });
      }
  
      const job = await fetchBulkJobProgress(
        req.db,
        new ObjectId(workspaceId),
        jobId
      );
  
      if (!job) {
        return res.status(404).json({ message: "Bulk job not found" });
      }
  
      const isCompleted = [
        "completed",
        "completed_with_errors"
      ].includes(job.status);
  
      const progress = isCompleted
        ? 100
        : job.total === 0
          ? 100
          : Math.floor((job.processed / job.total) * 100);
  
      return res.status(200).json({
        jobId: job._id,
        status: job.status,
        total: job.total,
        processed: job.processed,
        succeeded: job.succeeded,
        failed: job.failed,
        progress,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        completedAt: job.completedAt
      });
    } catch (error) {
      console.error("Failed to get bulk job progress:", error);
      return res.status(500).json({ message: "Internal server error" });
    }
  }
module.exports = { getOpportunities , postOpportunity, moveOpportunityStage, bulkUpdateOpportunities, getBulkJobProgress};