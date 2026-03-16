/**
 * Anomaly Detection Service
 * Runs checks on rent_roll_units after mapping or finalize.
 * Stores results in rent_roll_anomalies table.
 */
const { prisma } = require('../config/database');
const { v4: uuidv4 } = require('uuid');

const ANOMALY_TYPES = {
  MISSING_CONTRACTUAL_RENT: 'missing_contractual_rent',
  RENT_BELOW_70_PCT_MARKET: 'rent_below_70pct_market',
  MISSING_LEASE_EXPIRATION: 'missing_lease_expiration',
  VACANT_WITH_TENANT: 'vacant_with_tenant',
  OCCUPIED_NO_LEASE: 'occupied_no_lease',
  NEGATIVE_RENT: 'negative_rent',
  MISSING_UNIT_NO: 'missing_unit_no',
};

class RentRollAnomalyService {

  /**
   * Run all anomaly checks for a rent roll and persist results.
   * Returns array of detected anomalies.
   */
  async runDetection(rentRollId) {
    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
    });

    const anomalies = [];

    for (const u of units) {
      const unitAnomalies = this._checkUnit(u);
      for (const a of unitAnomalies) {
        anomalies.push({ ...a, unit_id: u.id, rent_roll_id: rentRollId });
      }
    }

    // Delete old anomalies for this rent roll
    await prisma.rentRollAnomaly.deleteMany({ where: { rent_roll_id: rentRollId } });

    // Bulk insert new anomalies
    if (anomalies.length > 0) {
      await prisma.rentRollAnomaly.createMany({
        data: anomalies.map((a) => ({
          id: uuidv4(),
          rent_roll_id: a.rent_roll_id,
          unit_id: a.unit_id,
          anomaly_type: a.anomaly_type,
          message: a.message,
          severity: a.severity,
        })),
      });
    }

    // Update has_anomalies flag
    await prisma.rentRoll.update({
      where: { id: rentRollId },
      data: { has_anomalies: anomalies.length > 0 },
    });

    return anomalies;
  }

  /**
   * Get all anomalies for a rent roll (with unit info)
   */
  async getAnomalies(rentRollId) {
    const anomalies = await prisma.rentRollAnomaly.findMany({
      where: { rent_roll_id: rentRollId },
      include: {
        unit: {
          select: { unit_no: true, floor_plan: true, market_rent: true, contractual_rent: true },
        },
      },
      orderBy: [{ severity: 'desc' }, { created_at: 'asc' }],
    });

    return anomalies.map((a) => ({
      id: a.id,
      unit_no: a.unit?.unit_no || '—',
      floor_plan: a.unit?.floor_plan || '—',
      anomaly_type: a.anomaly_type,
      message: a.message,
      severity: a.severity,
      market_rent: a.unit?.market_rent ? Number(a.unit.market_rent) : null,
      contractual_rent: a.unit?.contractual_rent ? Number(a.unit.contractual_rent) : null,
    }));
  }

  // ─── Private: check a single unit ─────────────────────────────────────────
  _checkUnit(u) {
    const issues = [];
    const occ = (u.occupancy_status || '').toLowerCase();
    const isOccupied = occ === 'occupied';
    const isVacant = occ === 'vacant' || occ === '' || occ === null;

    if (!u.unit_no) {
      issues.push({
        anomaly_type: ANOMALY_TYPES.MISSING_UNIT_NO,
        message: 'Unit number is missing',
        severity: 'warning',
      });
    }

    if (isOccupied && !u.contractual_rent) {
      issues.push({
        anomaly_type: ANOMALY_TYPES.MISSING_CONTRACTUAL_RENT,
        message: 'This unit has no Contractual Rent',
        severity: 'error',
      });
    }

    if (u.market_rent && u.contractual_rent && Number(u.contractual_rent) < Number(u.market_rent) * 0.7) {
      issues.push({
        anomaly_type: ANOMALY_TYPES.RENT_BELOW_70_PCT_MARKET,
        message: `Contractual Rent is more than 30% below Market Rent ($${Number(u.contractual_rent).toLocaleString()} vs $${Number(u.market_rent).toLocaleString()})`,
        severity: 'error',
      });
    }

    if (isOccupied && !u.lease_end_date) {
      issues.push({
        anomaly_type: ANOMALY_TYPES.MISSING_LEASE_EXPIRATION,
        message: 'Occupied unit has no lease expiration date',
        severity: 'warning',
      });
    }

    if (isOccupied && !u.tenant_name) {
      // soft warning only — not an error
    }

    if (u.tenant_name && (isVacant || occ === 'vacant')) {
      issues.push({
        anomaly_type: ANOMALY_TYPES.VACANT_WITH_TENANT,
        message: `Unit shows Vacant but has tenant name: "${u.tenant_name}"`,
        severity: 'warning',
      });
    }

    if (u.contractual_rent && Number(u.contractual_rent) < 0) {
      issues.push({
        anomaly_type: ANOMALY_TYPES.NEGATIVE_RENT,
        message: `Contractual Rent is negative ($${Number(u.contractual_rent).toLocaleString()})`,
        severity: 'error',
      });
    }

    return issues;
  }
}

module.exports = new RentRollAnomalyService();
