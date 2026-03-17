/**
 * Rent Roll Dashboard Controller
 * Handles: getDashboard, getAnomalies, resolveAnomaly, getHistoricals
 */
const dashboardService = require('../services/rentRollDashboard.service');
const { successResponse } = require('../utils/response');

// GET /deals/:dealId/rent-roll/:rentRollId/dashboard
const getDashboard = async (req, res, next) => {
  try {
    const data = await dashboardService.getDashboard(req.params.dealId, req.params.rentRollId);
    successResponse(res, data);
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/anomalies
const getAnomalies = async (req, res, next) => {
  try {
    const data = await dashboardService.getAnomalies(req.params.dealId, req.params.rentRollId);
    successResponse(res, data);
  } catch (err) { next(err); }
};

// POST /deals/:dealId/rent-roll/:rentRollId/anomalies/:anomalyId/resolve
const resolveAnomaly = async (req, res, next) => {
  try {
    const result = await dashboardService.resolveAnomaly(
      req.params.dealId, req.params.rentRollId, req.params.anomalyId
    );
    successResponse(res, result, 200, 'Anomaly resolved');
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/historicals
const getHistoricals = async (req, res, next) => {
  try {
    const data = await dashboardService.getHistoricals(req.params.dealId);
    successResponse(res, data);
  } catch (err) { next(err); }
};

module.exports = { getDashboard, getAnomalies, resolveAnomaly, getHistoricals };
