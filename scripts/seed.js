
require("dotenv").config();
const { deriveStatus } = require("../src/deriveStatus");

const { MongoClient, ObjectId } = require("mongodb");

const MONGO_URL = process.env.MONGODB_URI;
const DB_NAME = process.env.DB_NAME || "crm_assignment";

const TOTAL_OPPS = Number.parseInt(process.env.TOTAL_OPPS || "1200", 10);
const SMALL_WORKSPACE_OPPS = Number.parseInt(
  process.env.SMALL_WORKSPACE_OPPS || "2000",
  10
);

const OWNERS = 20;
const EIGHTEEN_MONTHS = 18 * 30 * 24 * 60 * 60 * 1000;

const PRIMARY_WORKSPACE_ID = new ObjectId(
  "000000000000000000000001"
);
const PRIMARY_PIPELINE_ID = new ObjectId(
  "000000000000000000000002"
);

const SMALL_WORKSPACES = Array.from({ length: 5 }, (_, i) => ({
  workspaceId: new ObjectId(
    String(11 + i).padStart(24, "0")
  ),
  pipelineId: new ObjectId(
    String(21 + i).padStart(24, "0")
  ),
  name: `Benchmark Workspace ${i + 1}`
}));

const STAGES = [
  { id: "new_lead", name: "New Lead", order: 1, closedKind: null, weight: 24 },
  { id: "contacted", name: "Contacted", order: 2, closedKind: null, weight: 18 },
  { id: "qualified", name: "Qualified", order: 3, closedKind: null, weight: 14 },
  { id: "proposal", name: "Proposal Sent", order: 4, closedKind: null, weight: 10 },
  { id: "negotiation", name: "Negotiation", order: 5, closedKind: null, weight: 8 },
  { id: "legal", name: "Legal Review", order: 6, closedKind: null, weight: 6 },
  { id: "procurement", name: "Procurement", order: 7, closedKind: null, weight: 5 },
  { id: "pilot", name: "Pilot", order: 8, closedKind: null, weight: 4 },
  { id: "on_hold", name: "On Hold", order: 9, closedKind: null, weight: 4 },
  { id: "renewal", name: "Renewal", order: 10, closedKind: null, weight: 3 },
  { id: "closed_won", name: "Closed Won", order: 11, closedKind: "won", weight: 2 },
  { id: "closed_lost", name: "Closed Lost", order: 12, closedKind: "lost", weight: 2 }
];


function pickStage() {
  const random = Math.random() * 100;
  let cumulativeWeight = 0;

  for (const stage of STAGES) {
    cumulativeWeight += stage.weight;

    if (random < cumulativeWeight) {
      return stage;
    }
  }

  return STAGES[0];
}

function validateConfiguration() {
  if (!Number.isInteger(TOTAL_OPPS) || TOTAL_OPPS <= 0) {
    throw new Error("TOTAL_OPPS must be a positive integer");
  }

  if (
    !Number.isInteger(SMALL_WORKSPACE_OPPS) ||
    SMALL_WORKSPACE_OPPS <= 0
  ) {
    throw new Error("SMALL_WORKSPACE_OPPS must be a positive integer");
  }

  const totalWeight = STAGES.reduce(
    (sum, stage) => sum + stage.weight,
    0
  );

  if (totalWeight !== 100) {
    throw new Error(`Stage weights must total 100, got ${totalWeight}`);
  }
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
      key: { workspaceId: 1, pipelineId: 1, _id: 1 },
      name: "chunk_scan_any_filter"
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

  await db.collection("bulk_job_results").createIndex(
    { jobId: 1, opportunityId: 1 },
    { unique: true, name: "job_opportunity_unique" }
  );
}

function createOwners() {
  return Array.from(
    { length: OWNERS },
    (_, i) =>
      new ObjectId(
        (i + 100).toString(16).padStart(24, "0")
      )
  );
}

function createOpportunities({
  count,
  workspaceId,
  pipelineId,
  owners,
  now
}) {
  const opportunities = [];
  const stageDistribution = {};

  for (let i = 0; i < count; i++) {
    const stage = pickStage();

    const createdAt = new Date(
      now - Math.floor(Math.random() * EIGHTEEN_MONTHS)
    );

    opportunities.push({
      _id: new ObjectId(),
      workspaceId,
      pipelineId,
      name: `Deal ${i + 1}`,
      valueMinor:
        50000 + Math.floor(Math.random() * (50000000 - 50000)),
      currency: "INR",
      status: deriveStatus(stage),
      stageId: stage.id,
      stageOrder: stage.order,
      ownerId: owners[Math.floor(Math.random() * owners.length)],
      version: 1,
      createdAt,
      updatedAt: createdAt
    });

    stageDistribution[stage.id] =
      (stageDistribution[stage.id] || 0) + 1;
  }

  return { opportunities, stageDistribution };
}

async function seedWorkspace({
  db,
  workspaceId,
  pipelineId,
  workspaceName,
  count,
  now
}) {
  await db.collection("opportunities").deleteMany({ workspaceId });
  await db.collection("transitions").deleteMany({ workspaceId });
  await db.collection("bulk_jobs").deleteMany({ workspaceId });
  await db.collection("bulk_job_results").deleteMany({ workspaceId });
  await db.collection("pipelines").deleteMany({ workspaceId });
  await db.collection("workspaces").deleteOne({ _id: workspaceId });

  await db.collection("workspaces").insertOne({
    _id: workspaceId,
    name: workspaceName,
    createdAt: new Date(now - EIGHTEEN_MONTHS)
  });

  const pipeline = {
    _id: pipelineId,
    workspaceId,
    name: "Sales Pipeline",
    stages: STAGES.map(({ weight, ...stage }) => stage),
    version: 1,
    createdAt: new Date(now - EIGHTEEN_MONTHS),
    updatedAt: new Date()
  };

  await db.collection("pipelines").insertOne(pipeline);

  const owners = createOwners();

  const { opportunities, stageDistribution } = createOpportunities({
    count,
    workspaceId,
    pipelineId,
    owners,
    now
  });

  if (opportunities.length > 0) {
    await db.collection("opportunities").insertMany(opportunities);
  }

  console.log(`\nWorkspace: ${workspaceName}`);
  console.log("Workspace ID:", workspaceId.toString());
  console.log("Pipeline ID:", pipelineId.toString());
  console.log("Opportunities:", opportunities.length);
  console.log("Stage distribution:", stageDistribution);
}

async function main() {
  validateConfiguration();

  if (!MONGO_URL) {
    throw new Error("MONGODB_URI is missing in .env");
  }

  const client = new MongoClient(MONGO_URL);

  try {
    await client.connect();

    const db = client.db(DB_NAME);

    console.log("Connected to MongoDB");

    await createIndexes(db);

    const now = Date.now();

    await seedWorkspace({
      db,
      workspaceId: PRIMARY_WORKSPACE_ID,
      pipelineId: PRIMARY_PIPELINE_ID,
      workspaceName: "Acme",
      count: TOTAL_OPPS,
      now
    });

    for (const workspace of SMALL_WORKSPACES) {
      await seedWorkspace({
        db,
        workspaceId: workspace.workspaceId,
        pipelineId: workspace.pipelineId,
        workspaceName: workspace.name,
        count: SMALL_WORKSPACE_OPPS,
        now
      });
    }

    console.log("\nSeed completed successfully!");
    console.log("Total workspaces: 6");
    console.log("Primary workspace opportunities:", TOTAL_OPPS);
    console.log(
      "Small workspace opportunities:",
      SMALL_WORKSPACE_OPPS * SMALL_WORKSPACES.length
    );
    console.log(
      "Total opportunities:",
      TOTAL_OPPS + SMALL_WORKSPACE_OPPS * SMALL_WORKSPACES.length
    );
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error("Seed failed:", error);
  process.exit(1);
});
