
require("dotenv").config();

const express = require("express");
const { connectDB } = require("./db");
const { createBulkMoveJob } = require("./jobService");

const app = express();
let db;

app.use(express.json());

// Health check API
app.get("/health", (req, res) => {
  res.status(200).json({
    status: "UP",
    message: "API server is working fine"
  });
});

async function startServer() {
  try {
    db = await connectDB();

    app.listen(process.env.PORT, () => {
      console.log(`API server running on port ${process.env.PORT}`);
    });
  } catch (error) {
    console.error("Failed to start API server:", error);
    process.exit(1);
  }
}

startServer();
