
require("dotenv").config();

const { MongoClient, ObjectId } = require("mongodb");

const MONGO_URL = process.env.MONGODB_URI;
const DB_NAME = process.env.DB_NAME || "crm_assignment";

const TOTAL_OPPS = 100;
const OWNERS = 20;
const ABANDONED_RATE = 0.03;
const EIGHTEEN_MONTHS = 18 * 30 * 24 * 60 * 60 * 1000;

// Fixed IDs make this seed safe to run again.
const workspaceId = new ObjectId("000000000000000000000001");
const pipelineId = new ObjectId("000000000000000000000002");

const STAGES = [
  { id: "new_lead", name: "New Lead", order: 1, closedKind: null, weight: 20 },
  { id: "contacted", name: "Contacted", order: 2, closedKind: null, weight: 16 },
  { id: "qualified", name: "Qualified", order: 3, closedKind: null, weight: 14 },
  { id: "proposal", name: "Proposal Sent", order: 4, closedKind: null, weight: 11 },
  { id: "negotiation", name: "Negotiation", order: 5, closedKind: null, weight: 9 },
  { id: "legal", name: "Legal Review", order: 6, closedKind: null, weight: 7 },
  { id: "procurement", name: "Procurement", order: 7, closedKind: null, weight: 5 },
  { id: "pilot", name: "Pilot", order: 8, closedKind: null, weight: 4 },
  { id: "on_hold", name: "On Hold", order: 9, closedKind: null, weight: 2 },
  { id: "renewal", name: "Renewal", order: 10, closedKind: null, weight: 2 },
  { id: "closed_won", name: "Closed Won", order: 11, closedKind: "won", weight: 6 },
  { id: "closed_lost", name: "Closed Lost", order: 12, closedKind: "lost", weight: 4 },
];

// Shared status logic. API and worker will import this same function.
function deriveStatus(stage) {
  if (stage.closedKind === "won") return "won";
  if (stage.closedKind === "lost") return "lost";
  return "open";
}

const TOTAL_WEIGHT = STAGES.reduce((sum, stage) => sum + stage.weight, 0);

function pickStage() {
  let random = Math.random() * TOTAL_WEIGHT;

  for (const stage of STAGES) {
    random -= stage.weight;
    if (random < 0) return stage;
  }

  return STAGES[STAGES.length - 1];
}

async function createIndexes(db) {
  await db.collection("pipelines").createIndexes([
    {
      key: { workspaceId: 1, name: 1 },
      name: "workspace_name",
      unique: true
    }
  ]);

  await db.collection("opportunities").createIndexes([
    {
      key: { workspaceId: 1, pipelineId: 1, stageId: 1, _id: 1 },
      name: "chunk_scan"
    },
    {
      key: { workspaceId: 1, ownerId: 1, status: 1, _id: 1 },
      name: "owner_status"
    },
    {
      key: { workspaceId: 1, updatedAt: -1, _id: -1 },
      name: "recent"
    }
  ]);

  await db.collection("transitions").createIndexes([
    {
      key: { opportunityId: 1, changedAt: -1 },
      name: "opp_history"
    },
    {
      key: { workspaceId: 1, changedAt: -1 },
      name: "workspace_feed"
    },
    {
      key: { jobId: 1, opportunityId: 1 },
      name: "job_opp",
      unique: true,
      partialFilterExpression: { jobId: { $exists: true } }
    }
  ]);

  await db.collection("bulk_jobs").createIndexes([
    {
      key: { workspaceId: 1, idempotencyKey: 1 },
      name: "idem",
      unique: true
    },
    {
      key: { workspaceId: 1, createdAt: -1 },
      name: "workspace_recent"
    },
    {
      key: { status: 1 },
      name: "running",
      partialFilterExpression: {
        status: { $in: ["queued", "running"] }
      }
    }
  ]);
}

async function main() {
  if (!MONGO_URL) {
    throw new Error("MONGODB_URI is missing in .env");
  }

  const client = new MongoClient(MONGO_URL);

  try {
    await client.connect();

    const db = client.db(DB_NAME);

    console.log("Connected to MongoDB");

    // Remove only this seed's previous data, never the entire database.
    await db.collection("opportunities").deleteMany({ workspaceId });
    await db.collection("transitions").deleteMany({ workspaceId });
    await db.collection("bulk_jobs").deleteMany({ workspaceId });
    await db.collection("pipelines").deleteMany({ workspaceId });
    await db.collection("workspaces").deleteOne({ _id: workspaceId });

    // Create indexes before inserting opportunities.
    await createIndexes(db);

    const now = Date.now();

    await db.collection("workspaces").insertOne({
      _id: workspaceId,
      name: "Acme",
      createdAt: new Date(now - EIGHTEEN_MONTHS)
    });

    const pipeline = {
      _id: pipelineId,
      workspaceId,
      name: "Sales Pipeline",
      stages: STAGES.map(({ weight, closedKind, ...stage }) => stage),
      version: 1,
      createdAt: new Date(now - EIGHTEEN_MONTHS),
      updatedAt: new Date()
    };

    await db.collection("pipelines").insertOne(pipeline);

    const owners = Array.from(
      { length: OWNERS },
      (_, i) => new ObjectId((i + 100).toString(16).padStart(24, "0"))
    );

    const opportunities = [];
    const byStage = {};
    const byStatus = {};

    for (let i = 0; i < TOTAL_OPPS; i++) {
      const stage = pickStage();

      const status =
        stage.closedKind === null && Math.random() < ABANDONED_RATE
          ? "abandoned"
          : deriveStatus(stage);

      const createdAt = new Date(
        now - Math.floor(Math.random() * EIGHTEEN_MONTHS)
      );

      opportunities.push({
        _id: new ObjectId(),
        workspaceId,
        pipelineId,
        name: `Deal ${i + 1}`,
        valueMinor: 50000 + Math.floor(Math.random() * (50000000 - 50000)),
        currency: "INR",
        status,
        stageId: stage.id,
        stageOrder: stage.order,
        ownerId: owners[Math.floor(Math.random() * owners.length)],
        version: 1,
        createdAt,
        updatedAt: createdAt
      });

      byStage[stage.id] = (byStage[stage.id] || 0) + 1;
      byStatus[status] = (byStatus[status] || 0) + 1;
    }

    await db.collection("opportunities").insertMany(opportunities);

    console.log("\nSeed completed!");
    console.log("Workspaces: 1");
    console.log("Pipelines: 1");
    console.log("Opportunities:", opportunities.length);
    console.log("By stage:", byStage);
    console.log("By status:", byStatus);
    console.log("Workspace ID:", workspaceId.toString());

  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error("Seed failed:", error);
  process.exit(1);
});
