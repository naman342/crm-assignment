
require("dotenv").config();

const { connectDB } = require("./db");

async function startWorker() {
  try {
    const db = await connectDB();

    console.log("Worker started successfully");

    setInterval(async () => {
      try {
        await db.command({ ping: 1 });
        console.log("Worker is working fine!");
      } catch (error) {
        console.error("Worker health check failed:", error.message);
      }
    }, 60 * 1000);

  } catch (error) {
    console.error("Worker failed to start:", error);
    process.exit(1);
  }
}

startWorker();
