/**
 * Rent Roll Routes v3
 * Existing + capture + analytics + anomalies + export + history
 */
const router = require('express').Router();
const upload = require('../middlewares/upload');
const { optionalAuth } = require('../middlewares/auth');

// ─── Existing (unchanged) ─────────────────────────────────────────────────────
const {
  listRentRolls, getLatest, getUnits: getLatestUnits,
  getUnitMix, createRentRoll,
} = require('../controllers/rentRoll.controller');

// ─── New capture + analytics + export ────────────────────────────────────────
const {
  upload: uploadFile, saveMapping,
  getFloorplans, updateFloorplans,
  getOccupancy, updateOccupancy,
  getCharges, updateCharges,
  updateRenovations, updateAffordability,
  finalize, getDashboard, getAnalytics,
  getWarnings, getHistory,
  getUnits: getCaptureUnits, getFloorPlanSummary,
  getById, deleteRentRoll, exportToExcel,
} = require('../controllers/rentRollCapture.controller');

// ─────────────────────────────────────────────────────────────────────────────
// Static list endpoints (no :rentRollId) — must come FIRST
// ─────────────────────────────────────────────────────────────────────────────

// GET  /api/v1/deals/:dealId/rent-roll
router.get('/:dealId/rent-roll', optionalAuth, listRentRolls);

// GET  /api/v1/deals/:dealId/rent-roll/latest
router.get('/:dealId/rent-roll/latest', optionalAuth, getLatest);

// GET  /api/v1/deals/:dealId/rent-roll/units  (latest snapshot)
router.get('/:dealId/rent-roll/units', optionalAuth, getLatestUnits);

// GET  /api/v1/deals/:dealId/rent-roll/unit-mix
router.get('/:dealId/rent-roll/unit-mix', optionalAuth, getUnitMix);

// GET  /api/v1/deals/:dealId/rent-roll/history  ← NEW
router.get('/:dealId/rent-roll/history', optionalAuth, getHistory);

// POST /api/v1/deals/:dealId/rent-roll/upload
router.post('/:dealId/rent-roll/upload', optionalAuth, upload.single('file'), uploadFile);

// POST /api/v1/deals/:dealId/rent-roll (manual create)
router.post('/:dealId/rent-roll', optionalAuth, createRentRoll);

// ─────────────────────────────────────────────────────────────────────────────
// Per-rent-roll endpoints (with :rentRollId)
// ─────────────────────────────────────────────────────────────────────────────

// Mapping
router.post('/:dealId/rent-roll/:rentRollId/mapping', optionalAuth, saveMapping);

// Wizard steps
router.get('/:dealId/rent-roll/:rentRollId/floorplans', optionalAuth, getFloorplans);
router.put('/:dealId/rent-roll/:rentRollId/floorplans', optionalAuth, updateFloorplans);
router.get('/:dealId/rent-roll/:rentRollId/occupancy', optionalAuth, getOccupancy);
router.put('/:dealId/rent-roll/:rentRollId/occupancy', optionalAuth, updateOccupancy);
router.get('/:dealId/rent-roll/:rentRollId/charges', optionalAuth, getCharges);
router.put('/:dealId/rent-roll/:rentRollId/charges', optionalAuth, updateCharges);
router.put('/:dealId/rent-roll/:rentRollId/renovations', optionalAuth, updateRenovations);
router.put('/:dealId/rent-roll/:rentRollId/affordability', optionalAuth, updateAffordability);
router.post('/:dealId/rent-roll/:rentRollId/finalize', optionalAuth, finalize);

// Dashboard + Analytics
router.get('/:dealId/rent-roll/:rentRollId/dashboard', optionalAuth, getDashboard);
router.get('/:dealId/rent-roll/:rentRollId/analytics', optionalAuth, getAnalytics);   // ← NEW (with filters)

// Warnings / Anomalies  ← NEW
router.get('/:dealId/rent-roll/:rentRollId/warnings', optionalAuth, getWarnings);

// Table view
router.get('/:dealId/rent-roll/:rentRollId/units', optionalAuth, getCaptureUnits);
router.get('/:dealId/rent-roll/:rentRollId/floor-plan-summary', optionalAuth, getFloorPlanSummary);

// Export  ← NEW
router.get('/:dealId/rent-roll/:rentRollId/export', optionalAuth, exportToExcel);

// CRUD
router.get('/:dealId/rent-roll/:rentRollId', optionalAuth, getById);
router.delete('/:dealId/rent-roll/:rentRollId', optionalAuth, deleteRentRoll);

module.exports = router;
