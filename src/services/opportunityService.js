
const { ObjectId } = require("mongodb");
const { deriveStatus } = require("../deriveStatus");

async function listOpportunities(db, workspaceId, stageId, page, limit) {
    const query = {
      workspaceId,
      stageId
    };
  
    const total = await db.collection("opportunities")
      .countDocuments(query);
  
    const data = await db.collection("opportunities")
      .find(query)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray();
  
    return {
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }
  
async function createOpportunity(db, opportunity) {
const result = await db.collection("opportunities").insertOne(opportunity);

return db.collection("opportunities").findOne({
    _id: result.insertedId
});
}

async function moveOpportunity(db, workspaceId, opportunityId, targetStageId) {
    const session = db.client.startSession();
  
    try {
        let updatedOpportunity;
  
        await session.withTransaction(async () => {
        const opportunities = db.collection("opportunities");
        const pipelines = db.collection("pipelines");
        const transitions = db.collection("transitions");
  
        const opportunity = await opportunities.findOne(
        {
            _id: new ObjectId(opportunityId),
            workspaceId
          },
          { session }
        );
  
        if (!opportunity) {
          throw new Error("Opportunity not found");
        }
  
        const pipeline = await pipelines.findOne(
          {
            _id: opportunity.pipelineId,
            workspaceId
          },
          { session }
        );
  
        if (!pipeline) {
          throw new Error("Pipeline not found");
        }
  
        const targetStage = pipeline.stages.find(
          stage => stage.id === targetStageId
        );
  
        if (!targetStage) {
          throw new Error("Invalid target stage");
        }
  
        if (opportunity.stageId === targetStageId) {
          throw new Error("Opportunity is already in this stage");
        }
  
        const now = new Date();
        const changedBy = new ObjectId("00000000000000000000006e");
  
        const result = await opportunities.updateOne({
            _id: opportunity._id,
            workspaceId,
            version: opportunity.version
          },
          {
            $set: {
              stageId: targetStage.id,
              stageOrder: targetStage.order,
              status: deriveStatus(targetStage),
              updatedAt: now
            },
            $inc: {
              version: 1
            }
          },
          { session }
        );
  
        if (result.modifiedCount === 0) {
          throw new Error("Opportunity was modified by another request");
        }
        
        await transitions.insertOne(
          {
            workspaceId,
            pipelineId: opportunity.pipelineId,
            opportunityId: opportunity._id,
            fromStageId: opportunity.stageId,
            toStageId: targetStage.id,
            changedBy,
            changedAt: now
          },
          { session }
        );
  
        updatedOpportunity = await opportunities.findOne({
            _id: opportunity._id,
            workspaceId
          },
          { session }
        );
      });
  
      return updatedOpportunity;
  
    } finally {
      await session.endSession();
    }
}

async function fetchBulkJobProgress(db, workspaceId, jobId) {
    const job = await db.collection("bulk_jobs").findOne({
      _id: new ObjectId(jobId),
      workspaceId
    });
  
    return job;
  }
  
module.exports = { listOpportunities , createOpportunity, moveOpportunity, fetchBulkJobProgress};