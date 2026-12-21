require("dotenv").config();

const { MongoClient, ObjectId } = require("mongodb");
const { buildOpportunityFilter } = require("../src/opportunityFilters");
const assert = require("assert");

async function runTest() {
  const client = new MongoClient(process.env.MONGODB_URI);

  try {
    await client.connect();

    const db = client.db(process.env.DB_NAME);

    const workspaceId = new ObjectId("000000000000000000000001");
    const pipelineId = new ObjectId("000000000000000000000002");

    const filters = {
      stageId: "qualified",
      status: "open"
    };

    const query = buildOpportunityFilter(
      filters,
      workspaceId,
      pipelineId
    );

    const count = await db.collection("opportunities").countDocuments(query);

    console.log("Matching opportunities:", count);

    assert.strictEqual(count, 15);

    console.log("Integration test passed!");
  } catch (error) {
    console.error("Integration test failed:", error);
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}

runTest();