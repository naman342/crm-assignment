
require("dotenv").config();

const { connectDB } = require("./db");
const { ObjectId } = require("mongodb");
const { buildOpportunityFilter } = require("./opportunityFilters");

const BATCH_SIZE = 100;
const POLL_INTERVAL = 2000;

const CHANGED_BY = new ObjectId("00000000000000000000006e");

async function processJob(db, job) {
  const jobs = db.collection("bulk_jobs");
  const opportunities = db.collection("opportunities");
  const transitions = db.collection("transitions");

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

    let lastId = null;

    while (true) {
      const batchQuery = lastId
        ? { ...query, _id: { $gt: lastId } }
        : query;

      const batch = await opportunities
        .find(batchQuery)
        .sort({ _id: 1 })
        .limit(BATCH_SIZE)
        .toArray();

      if (batch.length === 0) {
        break;
      }

      // Advance cursor even if individual records fail.
      lastId = batch[batch.length - 1]._id;

      let succeeded = 0;
      let failed = 0;

      for (const opportunity of batch) {
        // Already in target stage: no transition needed.
        if (opportunity.stageId === targetStage.id) {
            continue;
        }

        const session = db.client.startSession();

        try {
          await session.withTransaction(async () => {
            const now = new Date();

            const result = await opportunities.updateOne(
              {
                _id: opportunity._id,
                workspaceId: job.workspaceId,
                version: opportunity.version,
                stageId: opportunity.stageId
              },
              {
                $set: {
                  stageId: targetStage.id,
                  stageOrder: targetStage.order,
                  updatedAt: now
                },
                $inc: {
                  version: 1
                }
              },
              { session }
            );

            if (result.modifiedCount === 0) {
              throw new Error("Opportunity modified concurrently");
            }

            await transitions.insertOne(
              {
                workspaceId: job.workspaceId,
                pipelineId: job.pipelineId,
                opportunityId: opportunity._id,
                fromStageId: opportunity.stageId,
                toStageId: targetStage.id,
                changedBy: CHANGED_BY,
                changedAt: now,
                jobId: job._id
              },
              { session }
            );
          });

          succeeded++;
        } catch (error) {
          failed++;

          console.error(
            `Failed opportunity ${opportunity._id}:`,
            error.message
          );
        } finally {
          await session.endSession();
        }
      }

      await jobs.updateOne(
        { _id: job._id },
        {
          $inc: {
            processed: succeeded + failed,
            succeeded,
            failed
          }
        }
      );

      console.log(
        `Job ${job._id}: ${succeeded + failed} processed`
      );
    }

    const finalJob = await jobs.findOne({ _id: job._id });

    await jobs.updateOne(
    { _id: job._id },
    {
        $set: {
        status: finalJob.failed > 0 ? "completed_with_errors" : "completed",
        completedAt: new Date()
        }
    }
    );

    console.log(`Job completed: ${job._id}`);

  } catch (error) {
    console.error(`Job ${job._id} failed:`, error.message);

    await jobs.updateOne(
      { _id: job._id },
      {
        $set: {
          status: "failed",
          error: error.message,
          completedAt: new Date()
        }
      }
    );
  }
}

async function startWorker() {
  try {
    const db = await connectDB();

    console.log("Worker started successfully");

    while (true) {
      try {
        // Atomically claim one queued job.
        const job = await db.collection("bulk_jobs").findOneAndUpdate(
          { status: "queued" },
          {
            $set: {
              status: "running",
              startedAt: new Date()
            }
          },
          {
            sort: { createdAt: 1 },
            returnDocument: "after"
          }
        );

        if (job) {
          await processJob(db, job);
        } else {
          await new Promise(resolve =>
            setTimeout(resolve, POLL_INTERVAL)
          );
        }
      } catch (error) {
        console.error("Worker error:", error.message);

        await new Promise(resolve =>
          setTimeout(resolve, POLL_INTERVAL)
        );
      }
    }
  } catch (error) {
    console.error("Worker failed to start:", error);
    process.exit(1);
  }
}

startWorker();
