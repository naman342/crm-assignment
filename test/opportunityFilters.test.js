const { buildOpportunityFilter } = require("../src/opportunityFilters");
const { ObjectId } = require("mongodb");
const assert = require("assert");

const workspaceId = new ObjectId("000000000000000000000001");
const pipelineId = new ObjectId("000000000000000000000002");

const filters = {
  stageId: "qualified",
  status: "open",
  minValue: 100000,
  maxValue: 500000,
  createdFrom: "2026-01-01",
  createdTo: "2026-12-31"
};

const query = buildOpportunityFilter(
  filters,
  workspaceId,
  pipelineId
);

assert.strictEqual(query.workspaceId, workspaceId);
assert.strictEqual(query.pipelineId, pipelineId);
assert.strictEqual(query.stageId, "qualified");
assert.strictEqual(query.status, "open");
assert.strictEqual(query.valueMinor.$gte, 100000);
assert.strictEqual(query.valueMinor.$lte, 500000);
assert(query.createdAt.$gte instanceof Date);
assert(query.createdAt.$lte instanceof Date);

console.log("All opportunity filter tests passed!");