/**
 * Rent Roll Routes — Complete v4
 * 
 * All endpoints: /api/v1/deals/:dealId/rent-roll/...
 * 
 * Order matters:
 *   1. Static paths (no :rentRollId) FIRST
 *   2. Per-rent-roll paths AFTER
 */
const router = require('express').Router();
const upload = require('../middlewares/upload');
const { optionalAuth } = require('../middlewares/auth');

// ─── Existing basic endpoints ─────────────────────────────────────────────────
const {
  listRentRolls, getLatest, getUnits: getLatestUnits,
  getUnitMix, createRentRoll,
} = require('../controllers/rentRoll.controller');

// ─── Capture flow (upload → wizard → finalize) ────────────────────────────────
const {
  upload: uploadFile, saveMapping,
  getFloorplans, updateFloorplans,
  getOccupancy, updateOccupancy,
  getCharges, updateCharges,
  updateRenovations, updateAffordability,
  finalize,
  getWarnings, getHistory,
  getUnits: getCaptureUnits, getFloorPlanSummary,
  getById, deleteRentRoll, exportToExcel,
} = require('../controllers/rentRollCapture.controller');

// ─── Dashboard analytics (new) ────────────────────────────────────────────────
const {
  getDashboard, getAnomalies, resolveAnomaly, getHistoricals,
} = require('../controllers/rentRollDashboard.controller');

// =============================================================================
// STATIC / COLLECTION routes  (no :rentRollId — MUST come before /:rentRollId)
// =============================================================================

// GET  /api/v1/deals/:dealId/rent-roll
router.get('/:dealId/rent-roll', optionalAuth, listRentRolls);

// GET  /api/v1/deals/:dealId/rent-roll/latest
router.get('/:dealId/rent-roll/latest', optionalAuth, getLatest);

// GET  /api/v1/deals/:dealId/rent-roll/units  (latest snapshot)
router.get('/:dealId/rent-roll/units', optionalAuth, getLatestUnits);

// GET  /api/v1/deals/:dealId/rent-roll/unit-mix
router.get('/:dealId/rent-roll/unit-mix', optionalAuth, getUnitMix);

// GET  /api/v1/deals/:dealId/rent-roll/history  ← snapshot list with anomaly counts
router.get('/:dealId/rent-roll/history', optionalAuth, getHistory);

// GET  /api/v1/deals/:dealId/rent-roll/historicals  ← RedIQ-style comparison counts
router.get('/:dealId/rent-roll/historicals', optionalAuth, getHistoricals);

// POST /api/v1/deals/:dealId/rent-roll/upload
router.post('/:dealId/rent-roll/upload', optionalAuth, upload.single('file'), uploadFile);

// POST /api/v1/deals/:dealId/rent-roll (manual create)
router.post('/:dealId/rent-roll', optionalAuth, createRentRoll);

// =============================================================================
// PER-RENT-ROLL routes  (with :rentRollId)
// =============================================================================

// ── Column mapping ────────────────────────────────────────────────────────────
router.post('/:dealId/rent-roll/:rentRollId/mapping', optionalAuth, saveMapping);

// ── Wizard steps ─────────────────────────────────────────────────────────────
router.get('/:dealId/rent-roll/:rentRollId/floorplans', optionalAuth, getFloorplans);
router.put('/:dealId/rent-roll/:rentRollId/floorplans', optionalAuth, updateFloorplans);
router.get('/:dealId/rent-roll/:rentRollId/occupancy', optionalAuth, getOccupancy);
router.put('/:dealId/rent-roll/:rentRollId/occupancy', optionalAuth, updateOccupancy);
router.get('/:dealId/rent-roll/:rentRollId/charges', optionalAuth, getCharges);
router.put('/:dealId/rent-roll/:rentRollId/charges', optionalAuth, updateCharges);
router.put('/:dealId/rent-roll/:rentRollId/renovations', optionalAuth, updateRenovations);
router.put('/:dealId/rent-roll/:rentRollId/affordability', optionalAuth, updateAffordability);
router.post('/:dealId/rent-roll/:rentRollId/finalize', optionalAuth, finalize);

// ── Dashboard  ← NEW full analytics ─────────────────────────────────────────
router.get('/:dealId/rent-roll/:rentRollId/dashboard', optionalAuth, getDashboard);

// ── Anomalies ← NEW separate endpoint (vs /warnings) ────────────────────────
router.get('/:dealId/rent-roll/:rentRollId/anomalies', optionalAuth, getAnomalies);
router.post('/:dealId/rent-roll/:rentRollId/anomalies/:anomalyId/resolve', optionalAuth, resolveAnomaly);

// ── Warnings (server-side detection, kept for backward compat) ───────────────
router.get('/:dealId/rent-roll/:rentRollId/warnings', optionalAuth, getWarnings);

// ── Table & summary views ─────────────────────────────────────────────────────
router.get('/:dealId/rent-roll/:rentRollId/units', optionalAuth, getCaptureUnits);
router.get('/:dealId/rent-roll/:rentRollId/floor-plan-summary', optionalAuth, getFloorPlanSummary);

// ── Export ────────────────────────────────────────────────────────────────────
router.get('/:dealId/rent-roll/:rentRollId/export', optionalAuth, exportToExcel);

// ── CRUD ─────────────────────────────────────────────────────────────────────
router.get('/:dealId/rent-roll/:rentRollId', optionalAuth, getById);
router.delete('/:dealId/rent-roll/:rentRollId', optionalAuth, deleteRentRoll);

module.exports = router;
