const { MongoClient, ObjectId } = require("mongodb");
const { randomUUID } = require("node:crypto");
const { createIndexes } = require("../src/createIndexes");

async function setupTestDb() {
  const client = new MongoClient(
    process.env.MONGODB_URI ||
      "mongodb://127.0.0.1:27017/?replicaSet=rs0"
  );

  await client.connect();

  const dbName = `crm_assignment_test_${randomUUID()}`;
  const db = client.db(dbName);

  await createIndexes(db);

  const workspaceId = new ObjectId();
  const pipelineId = new ObjectId();

  const stages = [
    { id: "qualified", name: "Qualified", order: 1 },
    { id: "won", name: "Won", order: 2, closedKind: "won" },
    { id: "lost", name: "Lost", order: 3, closedKind: "lost" }
  ];

  await db.collection("pipelines").insertOne({
    _id: pipelineId,
    workspaceId,
    name: "Test Pipeline",
    stages
  });

  return {
    client,
    db,
    dbName,
    workspaceId,
    pipelineId,
    stages
  };
}

async function cleanupTestDb(client, dbName) {
  try {
    await client.db(dbName).dropDatabase();
  } finally {
    await client.close();
  }
}

async function seedOpportunities(
  db,
  workspaceId,
  pipelineId,
  count,
  stageId = "qualified"
) {
  const documents = Array.from({ length: count }, () => ({
    workspaceId,
    pipelineId,
    ownerId: new ObjectId(),
    stageId,
    stageOrder: 1,
    status: "open",
    valueMinor: 10000,
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date()
  }));

  if (documents.length > 0) {
    await db.collection("opportunities").insertMany(documents);
  }

  return db.collection("opportunities")
    .find({ workspaceId, pipelineId })
    .sort({ _id: 1 })
    .toArray();
}

module.exports = {
  setupTestDb,
  cleanupTestDb,
  seedOpportunities
};