const express = require("express");
const {
    getOpportunities,
    postOpportunity,
    moveOpportunityStage,
    bulkUpdateOpportunities,
    getBulkJobProgress
  } = require("../controllers/opportunityController");
const router = express.Router();

router.get("/", getOpportunities);
router.post("/", postOpportunity);
router.post("/:id/stage", moveOpportunityStage);
router.post("/bulk-update", bulkUpdateOpportunities);
router.get("/bulk-jobs/:jobId", getBulkJobProgress);


module.exports = router;