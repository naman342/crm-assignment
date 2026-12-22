
const { MongoClient } = require("mongodb");

const client = new MongoClient(process.env.MONGODB_URI);

async function connectDB() {
  await client.connect();
  console.log("MongoDB connected successfully");

  return client.db(process.env.DB_NAME || "crm_assignment");
}

module.exports = { connectDB };
