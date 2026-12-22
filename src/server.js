
require("dotenv").config();
const PORT = Number(process.env.PORT || 3000);
const express = require("express");
const { connectDB } = require("./db");
const opportunityRoutes = require("./routes/opportunityRoutes");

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
app.use((req, res, next) => {
    req.db = db;
    next();
  });
app.use("/opportunities", opportunityRoutes);
async function startServer() {
  try {
    db = await connectDB();

    app.listen(PORT, () => {
      console.log(`API server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start API server:", error);
    process.exit(1);
  }
}

startServer();
