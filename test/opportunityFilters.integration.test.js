const test = require("node:test");
const assert = require("node:assert/strict");

const { buildOpportunityFilter } = require("../src/opportunityFilters");

const {
  setupTestDb,
  cleanupTestDb,
  seedOpportunities
} = require("./fixture");

test("opportunity filter matches seeded records", async (t) => {
  const fixture = await setupTestDb();

  const {
    client,
    db,
    dbName,
    workspaceId,
    pipelineId
  } = fixture;

  t.after(async () => cleanupTestDb(client, dbName));

  await seedOpportunities(db, workspaceId, pipelineId, 3);

  const filters = {
    stageId: "qualified",
    status: "open"
  };

  const query = buildOpportunityFilter(
    filters,
    workspaceId,
    pipelineId
  );

  const count = await db.collection("opportunities")
    .countDocuments(query);

  assert.equal(count, 3);
});
