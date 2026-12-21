const express = require("express");
const { getOpportunities, postOpportunity, moveOpportunityStage } = require("../controllers/opportunityController");

const router = express.Router();

router.get("/", getOpportunities);
router.post("/", postOpportunity);
router.post("/:id/stage", moveOpportunityStage);


module.exports = router;