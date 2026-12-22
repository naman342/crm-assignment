const { spawn } = require("node:child_process");
const { MongoClient } = require("mongodb");

const MONGODB_URI =
  process.env.MONGODB_URI ||
  "mongodb://127.0.0.1:27017/crm_assignment?replicaSet=rs0";
const DB_NAME = process.env.DB_NAME || "crm_assignment";

const env = {
  ...process.env,
  MONGODB_URI,
  DB_NAME,
  TOTAL_OPPS: "1200",
  SMALL_WORKSPACE_OPPS: "2000"
};

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      env,
      ...options
    });

    child.on("error", reject);

    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code}`));
      }
    });
  });
}

async function verifyMongoDB() {
  const client = new MongoClient(MONGODB_URI);

  try {
    await client.connect();

    const result = await client.db("admin").command({ hello: 1 });

    if (!result.setName || !result.isWritablePrimary) {
      throw new Error("MongoDB must be running as a replica set primary");
    }

    console.log("MongoDB replica set is ready.");
  } finally {
    await client.close();
  }
}

async function main() {
  console.log("Preparing isolated setup database:", DB_NAME);

  await verifyMongoDB();

  console.log("\nSeeding sample data...");
  await run("node", ["scripts/seed.js"]);
  console.log("\nSetup database seeded successfully.");
  console.log("\nRunning tests...");
  await run("npm", ["test"]);
  console.log("\nAll tests passed.");
  console.log("\nStarting API...");
  const api = spawn("node", ["src/server.js"], {
    stdio: "inherit",
    env
  });

  console.log("\nStarting worker...");
  const worker = spawn("node", ["src/worker.js"], {
    stdio: "inherit",
    env
  });

  let shuttingDown = false;

  const shutdown = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log("\nStopping API and worker...");

    const children = [api, worker];

    const stopped = children.map((child) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve();
      }

      return new Promise((resolve) => {
        child.once("exit", resolve);
        child.kill("SIGTERM");
      });
    });

    await Promise.all(stopped);
    process.exit(exitCode);
  };

  process.on("SIGINT", () => shutdown(0));
  api.on("exit", (code) => {
    if (code !== 0 && code !== null) {
      console.error(`API exited unexpectedly with code ${code}`);
      shutdown(1);
    }
  });
  
  worker.on("exit", (code) => {
    if (code !== 0 && code !== null) {
      console.error(`Worker exited unexpectedly with code ${code}`);
      shutdown(1);
    }
  });
  
  process.on("SIGTERM", () => shutdown(0));

  console.log("\nSetup is running. Press Ctrl+C to stop.");
}

main().catch((error) => {
  console.error("\nSetup failed:", error.message);
  process.exit(1);
});