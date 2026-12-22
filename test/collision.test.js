const test = require("node:test");
const assert = require("node:assert/strict");
const { ObjectId } = require("mongodb");

const { moveOpportunity } = require("../src/services/opportunityService");
const { deriveStatus } = require("../src/deriveStatus");
const {
  setupTestDb,
  cleanupTestDb,
  seedOpportunities
} = require("./fixture");

test("deriveStatus returns correct status for each stage", () => {
  assert.equal(deriveStatus({ closedKind: "won" }), "won");
  assert.equal(deriveStatus({ closedKind: "lost" }), "lost");
  assert.equal(deriveStatus({}), "open");
});

test("moveOpportunity rejects when optimistic update loses a race", async (t) => {
    const fixture = await setupTestDb();
    const { client, db, workspaceId, pipelineId } = fixture;
  
    t.after(async () => cleanupTestDb(client, fixture.dbName));
  
    const [opportunity] = await seedOpportunities(
      db,
      workspaceId,
      pipelineId,
      1
    );
  
    const originalCollection = db.collection.bind(db);
  
    db.collection = (name, ...args) => {
      const collection = originalCollection(name, ...args);
  
      if (name !== "opportunities") return collection;
  
      return new Proxy(collection, {
        get(target, property) {
          if (property === "updateOne") {
            return async () => ({ modifiedCount: 0 });
          }
  
          const value = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        }
      });
    };
  
    await assert.rejects(
      moveOpportunity(db, workspaceId, opportunity._id, "won"),
      /Opportunity was modified by another request/
    );
  });
