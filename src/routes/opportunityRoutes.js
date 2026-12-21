const express = require("express");
const {
    getOpportunities,
    postOpportunity,
    moveOpportunityStage,
    bulkUpdateOpportunities
  } = require("../controllers/opportunityController");
const router = express.Router();

router.get("/", getOpportunities);
router.post("/", postOpportunity);
router.post("/:id/stage", moveOpportunityStage);
router.post("/bulk-update", bulkUpdateOpportunities);


module.exports = router;