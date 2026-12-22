const { ObjectId } = require("mongodb");
function buildOpportunityFilter(filters, workspaceId, pipelineId) {
    const query = {
      workspaceId,
      pipelineId
    };
  
    if (filters.stageId) {
      query.stageId = filters.stageId;
    }
  
    if (filters.ownerId) {
      query.ownerId = new ObjectId(filters.ownerId);
    }
  
    if (filters.status) {
      query.status = filters.status;
    }
  
    if (filters.minValue !== undefined || filters.maxValue !== undefined) {
      query.valueMinor = {};
  
      if (filters.minValue !== undefined) {
        query.valueMinor.$gte = filters.minValue;
      }
  
      if (filters.maxValue !== undefined) {
        query.valueMinor.$lte = filters.maxValue;
      }
    }
  
    if (filters.createdFrom || filters.createdTo) {
      query.createdAt = {};
  
      if (filters.createdFrom) {
        query.createdAt.$gte = new Date(filters.createdFrom);
      }
  
      if (filters.createdTo) {
        query.createdAt.$lte = new Date(filters.createdTo);
      }
    }
  
    return query;
  }
  
  module.exports = { buildOpportunityFilter };