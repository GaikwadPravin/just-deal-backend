const captureService = require('../services/rentRollCapture.service');
const anomalyService = require('../services/rentRollAnomalyService');
const analyticsService = require('../services/rentRollAnalytics.service');
const exportService = require('../services/rentRollExport.service');
const { prisma } = require('../config/database');
const { successResponse } = require('../utils/response');

// POST /deals/:dealId/rent-roll/upload
const upload = async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No file uploaded' });
    const totalUnits = parseInt(req.body.totalUnits) || 0;
    const result = await captureService.upload(
      req.params.dealId, req.file.buffer, req.file.originalname,
      totalUnits, req.user?.id
    );
    successResponse(res, result, 201, 'File uploaded successfully');
  } catch (err) { next(err); }
};

// POST /deals/:dealId/rent-roll/:rentRollId/mapping
const saveMapping = async (req, res, next) => {
  try {
    const result = await captureService.saveMapping(
      req.params.dealId, req.params.rentRollId, req.body.mapping
    );
    successResponse(res, result, 200, 'Mapping saved, units created');
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/floorplans
const getFloorplans = async (req, res, next) => {
  try {
    const data = await captureService.getFloorplans(req.params.dealId, req.params.rentRollId);
    successResponse(res, data);
  } catch (err) { next(err); }
};

// PUT /deals/:dealId/rent-roll/:rentRollId/floorplans
const updateFloorplans = async (req, res, next) => {
  try {
    const result = await captureService.updateFloorplans(
      req.params.dealId, req.params.rentRollId, req.body.floorplans
    );
    successResponse(res, result, 200, 'Floor plans updated');
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/occupancy
const getOccupancy = async (req, res, next) => {
  try {
    const data = await captureService.getOccupancy(req.params.dealId, req.params.rentRollId);
    successResponse(res, data);
  } catch (err) { next(err); }
};

// PUT /deals/:dealId/rent-roll/:rentRollId/occupancy
const updateOccupancy = async (req, res, next) => {
  try {
    const result = await captureService.updateOccupancy(
      req.params.dealId, req.params.rentRollId, req.body.occupancy
    );
    successResponse(res, result, 200, 'Occupancy updated');
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/charges
const getCharges = async (req, res, next) => {
  try {
    const data = await captureService.getCharges(req.params.dealId, req.params.rentRollId);
    successResponse(res, data);
  } catch (err) { next(err); }
};

// PUT /deals/:dealId/rent-roll/:rentRollId/charges
const updateCharges = async (req, res, next) => {
  try {
    const result = await captureService.updateCharges(
      req.params.dealId, req.params.rentRollId, req.body.charges
    );
    successResponse(res, result, 200, 'Charges updated');
  } catch (err) { next(err); }
};

// PUT /deals/:dealId/rent-roll/:rentRollId/renovations
const updateRenovations = async (req, res, next) => {
  try {
    const result = await captureService.updateRenovations(
      req.params.dealId, req.params.rentRollId, req.body.renovations
    );
    successResponse(res, result, 200, 'Renovations updated');
  } catch (err) { next(err); }
};

// PUT /deals/:dealId/rent-roll/:rentRollId/affordability
const updateAffordability = async (req, res, next) => {
  try {
    const result = await captureService.updateAffordability(
      req.params.dealId, req.params.rentRollId,
      req.body.has_affordable, req.body.lease_types
    );
    successResponse(res, result, 200, 'Affordability updated');
  } catch (err) { next(err); }
};

// POST /deals/:dealId/rent-roll/:rentRollId/finalize
// Runs anomaly detection automatically on finalize
const finalize = async (req, res, next) => {
  try {
    const result = await captureService.finalize(req.params.dealId, req.params.rentRollId);
    // Run anomaly detection after finalize
    try {
      await anomalyService.runDetection(req.params.rentRollId);
    } catch (anomErr) {
      // Don't fail finalize if anomaly detection has an issue
      console.warn('Anomaly detection warning:', anomErr.message);
    }
    successResponse(res, result, 200, 'Rent roll finalized');
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/dashboard
// Uses basic dashboard from capture service (fast, no filter params)
const getDashboard = async (req, res, next) => {
  try {
    const data = await captureService.getDashboard(req.params.dealId, req.params.rentRollId);
    successResponse(res, data);
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/analytics
// Full analytics with filter params for dynamic charts
const getAnalytics = async (req, res, next) => {
  try {
    const { rentRollId, dealId } = req.params;
    // Verify ownership
    const rr = await prisma.rentRoll.findFirst({ where: { id: rentRollId, deal_pk: dealId } });
    if (!rr) return res.status(404).json({ success: false, message: 'Rent roll not found' });

    const data = await analyticsService.getAnalytics(rentRollId, req.query);
    successResponse(res, data);
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/warnings
// Returns anomalies (runs detection if none stored yet)
const getWarnings = async (req, res, next) => {
  try {
    const { rentRollId, dealId } = req.params;
    const rr = await prisma.rentRoll.findFirst({ where: { id: rentRollId, deal_pk: dealId } });
    if (!rr) return res.status(404).json({ success: false, message: 'Rent roll not found' });

    // If no anomalies stored yet, run detection now
    const existingCount = await prisma.rentRollAnomaly.count({ where: { rent_roll_id: rentRollId } });
    if (existingCount === 0) {
      await anomalyService.runDetection(rentRollId);
    }

    const anomalies = await anomalyService.getAnomalies(rentRollId);
    successResponse(res, anomalies);
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/units
const getUnits = async (req, res, next) => {
  try {
    const { data, total, page, limit, totalPages } = await captureService.getUnits(
      req.params.dealId, req.params.rentRollId, req.query
    );
    res.status(200).json({
      success: true,
      data,
      meta: { total, page, limit, totalPages },
      timestamp: new Date().toISOString(),
    });
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/floor-plan-summary
const getFloorPlanSummary = async (req, res, next) => {
  try {
    const data = await captureService.getFloorPlanSummary(req.params.dealId, req.params.rentRollId, req.query);
    successResponse(res, data);
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId
const getById = async (req, res, next) => {
  try {
    const rr = await captureService.getById(req.params.dealId, req.params.rentRollId);
    successResponse(res, rr);
  } catch (err) { next(err); }
};

// DELETE /deals/:dealId/rent-roll/:rentRollId
const deleteRentRoll = async (req, res, next) => {
  try {
    const result = await captureService.delete(req.params.dealId, req.params.rentRollId);
    successResponse(res, result, 200, 'Rent roll deleted');
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/:rentRollId/export
// Returns xlsx buffer as file download
const exportToExcel = async (req, res, next) => {
  try {
    const { buffer, filename } = await exportService.exportToExcel(
      req.params.dealId, req.params.rentRollId
    );
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (err) { next(err); }
};

// GET /deals/:dealId/rent-roll/history
// Returns all rent rolls for a deal with anomaly counts for comparison
const getHistory = async (req, res, next) => {
  try {
    const { dealId } = req.params;
    const rentRolls = await prisma.rentRoll.findMany({
      where: { deal_pk: dealId },
      orderBy: { report_date: 'desc' },
      include: {
        _count: { select: { units: true } },
      },
    });

    // Get anomaly counts separately
    const rrIds = rentRolls.map(rr => rr.id);
    const anomalyCounts = await prisma.rentRollAnomaly.groupBy({
      by: ['rent_roll_id'],
      where: { rent_roll_id: { in: rrIds } },
      _count: { id: true },
    });
    const anomalyMap = {};
    for (const ac of anomalyCounts) {
      anomalyMap[ac.rent_roll_id] = ac._count.id;
    }

    const history = rentRolls.map((rr) => ({
      id: rr.id,
      report_date: rr.report_date,
      uploaded_at: rr.uploaded_at,
      total_units: rr.total_units || rr._count.units,
      occupied_units: rr.occupied_units,
      occupancy_pct: rr.occupancy_pct ? Number(rr.occupancy_pct) : null,
      has_anomalies: rr.has_anomalies,
      anomaly_count: anomalyMap[rr.id] || 0,
      processing_status: rr.processing_status,
    }));

    successResponse(res, history);
  } catch (err) { next(err); }
};

module.exports = {
  upload, saveMapping,
  getFloorplans, updateFloorplans,
  getOccupancy, updateOccupancy,
  getCharges, updateCharges,
  updateRenovations, updateAffordability,
  finalize, getDashboard, getAnalytics,
  getWarnings, getHistory,
  getUnits, getFloorPlanSummary,
  getById, deleteRentRoll, exportToExcel,
};
