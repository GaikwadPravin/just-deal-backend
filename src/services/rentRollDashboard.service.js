/**
 * Rent Roll Dashboard Service — Full Analytics Engine
 * Matches frontend DashboardData interface exactly.
 * 
 * Returns in ONE call:
 *   - KPI metrics (occupancy, rents, loss-to-lease, vacancy loss)
 *   - Donut charts (unit types, lease types, renovation)
 *   - Bar charts (monthly rent by floor plan, occupancy by type)
 *   - Lease expiration schedule (by month)
 *   - Loss-to-lease by floor plan
 *   - Renovation premium
 *   - Leasing trends (if lease_start_date exists)
 *   - Feature flags / settings
 */
const { prisma } = require('../config/database');
const AppError = require('../utils/AppError');

class RentRollDashboardService {

  async getDashboard(dealPk, rentRollId) {
    // Verify ownership
    const rr = await prisma.rentRoll.findFirst({
      where: { id: rentRollId, deal_pk: dealPk },
    });
    if (!rr) throw AppError.notFound('Rent roll not found');

    // Load ALL unit fields needed
    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      select: {
        id: true,
        unit_no: true,
        floor_plan: true,
        bedrooms: true,
        bathrooms: true,
        net_sqft: true,
        unit_type: true,
        lease_type: true,
        renovation_status: true,
        occupancy_status: true,
        market_rent: true,
        contractual_rent: true,
        net_effective_rent: true,
        lease_start_date: true,
        lease_end_date: true,
        move_in_date: true,
        tenant_name: true,
      },
    });

    const allUnits = units;
    const totalUnits = allUnits.length;

    if (totalUnits === 0) {
      return this._emptyDashboard();
    }

    // ─── Occupancy ──────────────────────────────────────────────────────────
    const OCCUPIED_STATUSES = ['occupied', 'current', 'notice-unrented', 'notice unrented'];
    const VACANT_STATUSES = ['vacant', 'vacant-unrented', 'vacant unrented', ''];

    const occupiedUnits = allUnits.filter(u =>
      OCCUPIED_STATUSES.includes((u.occupancy_status || '').toLowerCase())
    );
    const vacantUnits = allUnits.filter(u =>
      VACANT_STATUSES.includes((u.occupancy_status || '').toLowerCase()) ||
      !u.occupancy_status
    );
    const occupied = occupiedUnits.length;
    const vacant = allUnits.length - occupied;
    const occupancy_pct = totalUnits > 0
      ? Math.round((occupied / totalUnits) * 1000) / 10
      : 0;

    // ─── KPI Rent Metrics ───────────────────────────────────────────────────
    const toNum = v => v ? Number(v) : 0;

    const occupiedWithRent = occupiedUnits.filter(u => u.contractual_rent != null);
    const allWithMarket = allUnits.filter(u => u.market_rent != null);

    const total_monthly_rent = occupiedWithRent.reduce((s, u) => s + toNum(u.contractual_rent), 0);
    const total_market_rent = allUnits.reduce((s, u) => s + toNum(u.market_rent), 0);
    const avg_in_place_rent = occupiedWithRent.length > 0
      ? total_monthly_rent / occupiedWithRent.length : 0;
    const avg_market_rent = allWithMarket.length > 0
      ? allWithMarket.reduce((s, u) => s + toNum(u.market_rent), 0) / allWithMarket.length : 0;

    // Loss to lease: for occupied units where we have both rents
    const lossUnits = occupiedUnits.filter(u => u.market_rent != null && u.contractual_rent != null);
    const loss_to_lease = lossUnits.reduce((s, u) =>
      s + Math.max(0, toNum(u.market_rent) - toNum(u.contractual_rent)), 0);
    const loss_to_lease_pct = total_market_rent > 0
      ? Math.round((loss_to_lease / total_market_rent) * 1000) / 10 : 0;

    // Vacancy loss: vacant units * market rent
    const vacancy_loss = vacantUnits.reduce((s, u) => s + toNum(u.market_rent), 0);

    // ─── Donut Charts ───────────────────────────────────────────────────────
    const unit_types = this._groupCount(allUnits, u => {
      if (u.bedrooms === 0) return 'Studio';
      if (u.bedrooms != null) return `${u.bedrooms} Bed`;
      return u.unit_type || 'Unknown';
    });

    const lease_types = this._groupCount(allUnits, u => u.lease_type || 'Market');
    const renovation_status = this._groupCount(allUnits, u => u.renovation_status || 'Unrenovated');

    // ─── Monthly Rent by Floor Plan ─────────────────────────────────────────
    const fpMap = new Map();
    allUnits.forEach(u => {
      const fp = u.floor_plan || u.unit_type || 'Unknown';
      const cur = fpMap.get(fp) || {
        in_place_sum: 0, market_sum: 0, sqft_sum: 0, count: 0
      };
      cur.in_place_sum += toNum(u.contractual_rent);
      cur.market_sum += toNum(u.market_rent);
      cur.sqft_sum += toNum(u.net_sqft);
      cur.count += 1;
      fpMap.set(fp, cur);
    });

    const monthly_rent = Array.from(fpMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([floor_plan, d]) => ({
        floor_plan,
        in_place: d.count > 0 ? Math.round(d.in_place_sum / d.count) : 0,
        market: d.count > 0 ? Math.round(d.market_sum / d.count) : 0,
        in_place_total: Math.round(d.in_place_sum),
        market_total: Math.round(d.market_sum),
        in_place_psf: d.sqft_sum > 0
          ? Math.round((d.in_place_sum / d.sqft_sum) * 100) / 100 : 0,
        market_psf: d.sqft_sum > 0
          ? Math.round((d.market_sum / d.sqft_sum) * 100) / 100 : 0,
        units: d.count,
      }));

    // ─── Lease Expiration Schedule ──────────────────────────────────────────
    const leaseExpMap = new Map();
    allUnits.forEach(u => {
      if (!u.lease_end_date) return;
      const d = new Date(u.lease_end_date);
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const cur = leaseExpMap.get(month) || { count: 0, rent: 0 };
      cur.count += 1;
      cur.rent += toNum(u.contractual_rent);
      leaseExpMap.set(month, cur);
    });
    const lease_expiration = Array.from(leaseExpMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, d]) => ({
        month,
        count: d.count,
        pct_units: totalUnits > 0 ? Math.round((d.count / totalUnits) * 1000) / 10 : 0,
        pct_rent: total_monthly_rent > 0
          ? Math.round((d.rent / total_monthly_rent) * 1000) / 10 : 0,
      }));

    // ─── Loss to Lease by Floor Plan ────────────────────────────────────────
    const loss_to_lease_by_fp = Array.from(fpMap.entries())
      .map(([name, d]) => ({
        name,
        loss: Math.max(0, Math.round(d.market_sum - d.in_place_sum)),
      }))
      .filter(r => r.loss > 0)
      .sort((a, b) => b.loss - a.loss);

    // ─── Renovation Premium ─────────────────────────────────────────────────
    const renovRentMap = new Map();
    allUnits.forEach(u => {
      const status = u.renovation_status || 'Unrenovated';
      const cur = renovRentMap.get(status) || { sum: 0, count: 0 };
      cur.sum += toNum(u.contractual_rent);
      cur.count += 1;
      renovRentMap.set(status, cur);
    });
    const renovation_premium = Array.from(renovRentMap.entries()).map(([status, d]) => ({
      status,
      avg_rent: d.count > 0 ? Math.round(d.sum / d.count) : 0,
    }));
    const rent_by_renovation = renovation_premium.map(r => ({
      status: r.status,
      rent: r.avg_rent,
    }));

    // ─── Occupancy by Unit Type ─────────────────────────────────────────────
    const occByType = new Map();
    allUnits.forEach(u => {
      const type = u.bedrooms === 0 ? 'Studio'
        : u.bedrooms != null ? `${u.bedrooms} Bed`
        : u.unit_type || 'Unknown';
      const cur = occByType.get(type) || { occupied: 0, vacant: 0 };
      const isOcc = OCCUPIED_STATUSES.includes((u.occupancy_status || '').toLowerCase());
      if (isOcc) cur.occupied += 1;
      else cur.vacant += 1;
      occByType.set(type, cur);
    });
    const occupancy_by_type = Array.from(occByType.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, d]) => ({ name, occupied: d.occupied, vacant: d.vacant }));

    // ─── Leasing Trends (from lease_start_date) ─────────────────────────────
    const trendMap = new Map();
    allUnits.forEach(u => {
      if (!u.lease_start_date) return;
      const d = new Date(u.lease_start_date);
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      trendMap.set(month, (trendMap.get(month) || 0) + 1);
    });
    const leasing_trends = Array.from(trendMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-24) // last 24 months
      .map(([month, leases]) => ({ month, leases }));

    // --- Lease Timeline (Gantt) ---------------------------------------------
    const lease_timeline = allUnits
      .filter(u => u.lease_start_date && u.lease_end_date)
      .map(u => ({
        unit_no: u.unit_no,
        start: u.lease_start_date,
        end: u.lease_end_date,
        tenant: u.tenant_name || 'Tenant'
      }));

    // ─── Feature Flags / Settings ────────────────────────────────────────────
    const rentTypes = [...new Set(allUnits.map(u => u.lease_type || 'Market').filter(Boolean))];
    const renovationStatuses = [...new Set(allUnits.map(u => u.renovation_status || 'Unrenovated').filter(Boolean))];

    const hasLeaseTypes = rentTypes.length > 1 || !rentTypes.every(t => t === 'Market');
    const hasRenovations = renovationStatuses.length > 1 || !renovationStatuses.every(r => r === 'Unrenovated');
    const hasLeaseDates = allUnits.some(u => u.lease_end_date != null);
    const hasLeaseSignDate = allUnits.some(u => u.lease_start_date != null);
    const hasMoveInDate = allUnits.some(u => u.move_in_date != null);
    const hasBeds = allUnits.some(u => u.bedrooms != null);
    const hasBaths = allUnits.some(u => u.bathrooms != null);
    const hasNetSf = allUnits.some(u => u.net_sqft != null && Number(u.net_sqft) > 0);

    const settings = {
      hasLeaseTypes,
      hasRenovations,
      hasLeaseDates,
      hasLeaseSignDate,
      hasMoveInDate,
      hasBeds,
      hasBaths,
      hasNetSf,
      rentTypes,
      renovationStatuses,
    };

    return {
      // Donut charts
      unit_types,
      lease_types,
      renovation_status,
      // Counts
      total_units: totalUnits,
      occupied,
      vacant,
      occupancy_pct,
      // KPI metrics
      avg_market_rent: Math.round(avg_market_rent),
      avg_in_place_rent: Math.round(avg_in_place_rent),
      total_monthly_rent: Math.round(total_monthly_rent),
      total_market_rent: Math.round(total_market_rent),
      loss_to_lease: Math.round(loss_to_lease),
      loss_to_lease_pct,
      vacancy_loss: Math.round(vacancy_loss),
      // Bar charts
      monthly_rent,
      occupancy_by_type,
      // Timeline charts
      lease_expiration,
      leasing_trends,
      // Analysis charts
      loss_to_lease_by_fp,
      renovation_premium,
      rent_by_renovation,
      // Feature flags
      settings,
      lease_timeline,
    };
  }

  // ─── Anomalies ───────────────────────────────────────────────────────────
  async getAnomalies(dealPk, rentRollId) {
    const rr = await prisma.rentRoll.findFirst({
      where: { id: rentRollId, deal_pk: dealPk },
    });
    if (!rr) throw AppError.notFound('Rent roll not found');

    // Get from stored anomalies table
    const stored = await prisma.rentRollAnomaly.findMany({
      where: { rent_roll_id: rentRollId },
      include: {
        unit: { select: { unit_no: true, floor_plan: true, market_rent: true, contractual_rent: true } },
      },
      orderBy: [{ severity: 'asc' }, { created_at: 'asc' }],
    }).catch(() => []);

    if (stored.length > 0) {
      return stored.map(a => ({
        id: a.id,
        unit_id: a.unit_id,
        unit_no: a.unit?.unit_no || '—',
        anomaly_type: a.anomaly_type,
        message: a.message,
        severity: a.severity,
      }));
    }

    // Fallback: compute on-the-fly from units
    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      select: { id: true, unit_no: true, market_rent: true, contractual_rent: true, occupancy_status: true },
    });

    const anomalies = [];
    const OCCUPIED = ['occupied', 'current'];
    units.forEach(u => {
      const occ = (u.occupancy_status || '').toLowerCase();
      const isOccupied = OCCUPIED.includes(occ);
      const cr = u.contractual_rent ? Number(u.contractual_rent) : 0;
      const mr = u.market_rent ? Number(u.market_rent) : 0;

      if (isOccupied && !cr) {
        anomalies.push({
          id: `${u.id}-no-rent`,
          unit_id: u.id,
          unit_no: u.unit_no || '?',
          anomaly_type: 'missing_rent',
          message: 'This unit has no Contractual Rent',
          severity: 'warning',
        });
      }
      if (mr > 0 && cr > 0 && cr < mr * 0.7) {
        anomalies.push({
          id: `${u.id}-low-rent`,
          unit_id: u.id,
          unit_no: u.unit_no || '?',
          anomaly_type: 'below_market',
          message: `Contractual Rent ($${cr.toLocaleString()}) is more than 30% below Market Rent ($${mr.toLocaleString()})`,
          severity: 'warning',
        });
      }
      if (cr < 0) {
        anomalies.push({
          id: `${u.id}-neg-rent`,
          unit_id: u.id,
          unit_no: u.unit_no || '?',
          anomaly_type: 'negative_rent',
          message: 'This unit has negative Contractual Rent',
          severity: 'error',
        });
      }
    });
    return anomalies;
  }

  // ─── Resolve anomaly ─────────────────────────────────────────────────────
  async resolveAnomaly(dealPk, rentRollId, anomalyId) {
    const rr = await prisma.rentRoll.findFirst({ where: { id: rentRollId, deal_pk: dealPk } });
    if (!rr) throw AppError.notFound('Rent roll not found');
    try {
      await prisma.rentRollAnomaly.delete({ where: { id: anomalyId } });
      // Update has_anomalies flag
      const remaining = await prisma.rentRollAnomaly.count({ where: { rent_roll_id: rentRollId } });
      if (remaining === 0) {
        await prisma.rentRoll.update({ where: { id: rentRollId }, data: { has_anomalies: false } });
      }
    } catch (e) { /* already deleted or non-persistent */ }
    return { resolved: true };
  }

  // ─── Historicals (matches frontend getHistoricals call) ──────────────────
  async getHistoricals(dealPk) {
    const rentRolls = await prisma.rentRoll.findMany({
      where: { deal_pk: dealPk },
      orderBy: { report_date: 'desc' },
      select: { id: true, report_date: true },
    });
    return {
      rent_roll_count: rentRolls.length,
      historicals_count: 0, // comparison rent rolls not yet supported
      latest_date: rentRolls[0]?.report_date || null,
    };
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────
  _groupCount(arr, keyFn) {
    const counts = {};
    arr.forEach(item => {
      const k = typeof keyFn === 'function' ? keyFn(item) : (item[keyFn] || 'Unknown');
      counts[k] = (counts[k] || 0) + 1;
    });
    return Object.entries(counts)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);
  }

  _emptyDashboard() {
    const empty = {
      unit_types: [], lease_types: [], renovation_status: [],
      total_units: 0, occupied: 0, vacant: 0, occupancy_pct: 0,
      avg_market_rent: 0, avg_in_place_rent: 0,
      total_monthly_rent: 0, total_market_rent: 0,
      loss_to_lease: 0, loss_to_lease_pct: 0, vacancy_loss: 0,
      monthly_rent: [], lease_expiration: [],
      loss_to_lease_by_fp: [], renovation_premium: [],
      rent_by_renovation: [], occupancy_by_type: [], leasing_trends: [],
      settings: {
        hasLeaseTypes: false, hasRenovations: false, hasLeaseDates: false,
        hasLeaseSignDate: false, hasMoveInDate: false,
        hasBeds: false, hasBaths: false, hasNetSf: false,
        rentTypes: [], renovationStatuses: [],
      },
    };
    return empty;
  }
}

module.exports = new RentRollDashboardService();
