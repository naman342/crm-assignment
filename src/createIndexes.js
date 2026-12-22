
require("dotenv").config();

const { MongoClient } = require("mongodb");

async function createIndexes(db) {
    console.log("Creating MongoDB indexes...");

    // Opportunities indexes
    await db.collection("opportunities").createIndexes([
      {
        key: {
          workspaceId: 1,
          pipelineId: 1,
          stageId: 1,
          _id: 1
        },
        name: "chunk_scan"
      },
      {
        key: {
          workspaceId: 1,
          pipelineId: 1,
          _id: 1
        },
        name: "chunk_scan_any_filter"
      },
      {
        key: {
          workspaceId: 1,
          ownerId: 1,
          status: 1,
          _id: 1
        },
        name: "owner_status"
      },
      {
        key: {
          workspaceId: 1,
          updatedAt: -1,
          _id: -1
        },
        name: "recent"
      },
      {
        key: {
          workspaceId: 1,
          stageId: 1,
          createdAt: -1
        },
        name: "stage_recent"
      }
    ]);

    // Pipelines indexes
    await db.collection("pipelines").createIndexes([
      {
        key: {
          workspaceId: 1,
          name: 1
        },
        name: "workspace_name",
        unique: true
      }
    ]);

    // Transitions indexes
    await db.collection("transitions").createIndexes([
      {
        key: {
          opportunityId: 1,
          changedAt: -1
        },
        name: "opp_history"
      },
      {
        key: {
          workspaceId: 1,
          changedAt: -1
        },
        name: "workspace_feed"
      },
      {
        key: {
          jobId: 1
        },
        name: "by_job",
        sparse: true
      },
      {
        key: {
          jobId: 1,
          opportunityId: 1
        },
        name: "job_opp",
        unique: true,
        partialFilterExpression: {
          jobId: { $exists: true }
        }
      }
    ]);

    // Bulk jobs indexes
    await db.collection("bulk_jobs").createIndexes([
      {
        key: {
          workspaceId: 1,
          idempotencyKey: 1
        },
        name: "idem",
        unique: true
      },
      {
        key: {
          workspaceId: 1,
          createdAt: -1
        },
        name: "workspace_recent"
      },
      {
        key: {
          status: 1
        },
        name: "running",
        partialFilterExpression: {
          status: {
            $in: ["queued", "running"]
          }
        }
      }
    ]);

    // Bulk job results indexes
    await db.collection("bulk_job_results").createIndex(
      {
        jobId: 1,
        opportunityId: 1
      },
      {
        unique: true,
        name: "job_opportunity_unique"
      }
    );

    console.log("All indexes created successfully!");
}

module.exports = { createIndexes };

if (require.main === module) {
    async function main() {
      const client = new MongoClient(process.env.MONGODB_URI);

      try {
        await client.connect();

        const db = client.db(process.env.DB_NAME || "crm_assignment");

        console.log("Creating MongoDB indexes...");
        await createIndexes(db);

      } catch (error) {
        console.error("Index creation failed:", error);
        process.exitCode = 1;

      } finally {
        await client.close();
      }
    }

    main();
}
