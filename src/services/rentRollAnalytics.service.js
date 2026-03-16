/**
 * Rent Roll Analytics Service
 * Generates dashboard-ready analytics that respond to filter parameters.
 * Filters: monthly_rent (total|per_unit|per_sf), in_place_rent (contractual|net_effective),
 *          lease_exp_by (units|pct_units|pct_rent), detail (array of dimension breakdowns)
 */
const { prisma } = require('../config/database');
const AppError = require('../utils/AppError');

class RentRollAnalyticsService {

  /**
   * Full analytics response used by the dashboard.
   * Recalculates everything based on filter params.
   */
  async getAnalytics(rentRollId, filters = {}) {
    const {
      monthly_rent = 'per_unit',
      in_place_rent = 'contractual',
      lease_exp_by = 'units',
      lease_exp_shown = 'by_bed',
    } = filters;

    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
    });

    if (!units.length) {
      return this._emptyAnalytics();
    }

    const rentField = in_place_rent === 'net_effective' ? 'net_effective_rent' : 'contractual_rent';

    return {
      // Donut charts
      unit_types: this._groupCount(units, 'unit_type', 'Unknown'),
      lease_types: this._groupCount(units, 'lease_type', 'Market Rate'),
      renovation_status: this._groupCount(units, 'renovation_status', 'Unrenovated'),
      occupancy_status: this._groupCount(units, 'occupancy_status', 'Unknown'),

      // Summary stats
      total_units: units.length,
      occupied: units.filter(u => u.occupancy_status?.toLowerCase() === 'occupied').length,
      occupancy_pct: this._pct(
        units.filter(u => u.occupancy_status?.toLowerCase() === 'occupied').length,
        units.length
      ),

      // Monthly rent bar chart (in-place vs market by floor plan)
      monthly_rents: this._monthlyRentsByFloorPlan(units, monthly_rent, rentField),

      // Lease expiration schedule
      lease_expiration_schedule: this._leaseExpirationSchedule(units, lease_exp_by, lease_exp_shown),

      // Occupancy bar chart
      occupancy_chart: this._occupancyByType(units),

      // Renovation breakdown
      renovation_breakdown: this._renovationBreakdown(units, rentField),

      // In-place rent by renovation status
      rent_by_renovation: this._rentByRenovation(units, rentField),

      // Loss to lease
      loss_to_lease: this._lossToLease(units),
    };
  }

  // ─── Monthly Rents by Floor Plan ──────────────────────────────────────────
  _monthlyRentsByFloorPlan(units, mode, rentField) {
    const grouped = {};

    for (const u of units) {
      const key = u.floor_plan || u.unit_type || 'Other';
      if (!grouped[key]) {
        grouped[key] = {
          name: key,
          inPlaceTotal: 0,
          marketTotal: 0,
          sqftTotal: 0,
          count: 0,
        };
      }
      grouped[key].count++;
      grouped[key].inPlaceTotal += Number(u[rentField]) || 0;
      grouped[key].marketTotal += Number(u.market_rent) || 0;
      grouped[key].sqftTotal += Number(u.net_sqft) || 0;
    }

    return Object.values(grouped).map((g) => {
      let inPlace, market;
      if (mode === 'total') {
        inPlace = Math.round(g.inPlaceTotal);
        market = Math.round(g.marketTotal);
      } else if (mode === 'per_sf') {
        inPlace = g.sqftTotal > 0 ? Math.round((g.inPlaceTotal / g.sqftTotal) * 100) / 100 : 0;
        market = g.sqftTotal > 0 ? Math.round((g.marketTotal / g.sqftTotal) * 100) / 100 : 0;
      } else {
        // per_unit (default)
        inPlace = g.count > 0 ? Math.round(g.inPlaceTotal / g.count) : 0;
        market = g.count > 0 ? Math.round(g.marketTotal / g.count) : 0;
      }
      return { name: g.name, 'In-Place': inPlace, Market: market };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  // ─── Lease Expiration Schedule ─────────────────────────────────────────────
  _leaseExpirationSchedule(units, by, shown) {
    const occupiedUnits = units.filter(u =>
      u.occupancy_status?.toLowerCase() === 'occupied' && u.lease_end_date
    );

    if (!occupiedUnits.length) return [];

    // Group by month
    const byMonth = {};
    const totalUnits = occupiedUnits.length;
    const totalRent = occupiedUnits.reduce((s, u) => s + (Number(u.contractual_rent) || 0), 0);

    for (const u of occupiedUnits) {
      const d = new Date(u.lease_end_date);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

      if (!byMonth[key]) {
        byMonth[key] = { month: label, key, units: 0, rent: 0 };
      }
      byMonth[key].units++;
      byMonth[key].rent += Number(u.contractual_rent) || 0;
    }

    // Sort and compute the metric based on 'by' filter
    return Object.values(byMonth)
      .sort((a, b) => a.key.localeCompare(b.key))
      .slice(0, 18) // next 18 months
      .map((m) => {
        let value;
        if (by === 'pct_units') value = this._pct(m.units, totalUnits);
        else if (by === 'pct_rent') value = this._pct(m.rent, totalRent);
        else value = m.units;
        return { month: m.month, units: value, rent: Math.round(m.rent) };
      });
  }

  // ─── Occupancy by Unit Type ────────────────────────────────────────────────
  _occupancyByType(units) {
    const grouped = {};
    for (const u of units) {
      const key = u.unit_type || 'Residential';
      if (!grouped[key]) grouped[key] = { name: key, Occupied: 0, Vacant: 0 };
      const occ = u.occupancy_status?.toLowerCase();
      if (occ === 'occupied') grouped[key].Occupied++;
      else grouped[key].Vacant++;
    }
    return Object.values(grouped);
  }

  // ─── Renovation Breakdown ─────────────────────────────────────────────────
  _renovationBreakdown(units, rentField) {
    const grouped = {};
    for (const u of units) {
      const key = u.renovation_status || 'Unrenovated';
      if (!grouped[key]) grouped[key] = { name: key, count: 0, totalRent: 0 };
      grouped[key].count++;
      grouped[key].totalRent += Number(u[rentField]) || 0;
    }
    return Object.values(grouped).map((g) => ({
      name: g.name,
      count: g.count,
      avg_rent: g.count > 0 ? Math.round(g.totalRent / g.count) : 0,
    }));
  }

  // ─── In-Place Rent by Renovation Status ───────────────────────────────────
  _rentByRenovation(units, rentField) {
    const grouped = {};
    for (const u of units) {
      const key = u.renovation_status || 'Unrenovated';
      if (!grouped[key]) grouped[key] = { status: key, total: 0, count: 0 };
      grouped[key].total += Number(u[rentField]) || 0;
      grouped[key].count++;
    }
    return Object.values(grouped).map((g) => ({
      status: g.status,
      rent: g.count > 0 ? Math.round(g.total / g.count) : 0,
    }));
  }

  // ─── Loss to Lease ────────────────────────────────────────────────────────
  _lossToLease(units) {
    const occupiedUnits = units.filter(u => u.occupancy_status?.toLowerCase() === 'occupied');

    // Group by month based on lease_start_date
    const byMonth = {};
    for (const u of occupiedUnits) {
      if (!u.lease_start_date) continue;
      const d = new Date(u.lease_start_date);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
      if (!byMonth[key]) byMonth[key] = { month: label, key, loss: 0 };
      const market = Number(u.market_rent) || 0;
      const actual = Number(u.contractual_rent) || 0;
      byMonth[key].loss += Math.max(0, market - actual);
    }

    return Object.values(byMonth)
      .sort((a, b) => a.key.localeCompare(b.key))
      .slice(0, 12)
      .map((m) => ({ month: m.month, loss: Math.round(m.loss) }));
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────
  _groupCount(arr, field, defaultVal) {
    const counts = {};
    for (const item of arr) {
      const key = item[field] || defaultVal;
      counts[key] = (counts[key] || 0) + 1;
    }
    return Object.entries(counts)
      .map(([name, value]) => ({ name, value }))
      .sort((a, b) => b.value - a.value);
  }

  _pct(num, total) {
    return total > 0 ? Math.round((num / total) * 1000) / 10 : 0;
  }

  _emptyAnalytics() {
    return {
      unit_types: [], lease_types: [], renovation_status: [], occupancy_status: [],
      total_units: 0, occupied: 0, occupancy_pct: 0,
      monthly_rents: [], lease_expiration_schedule: [],
      occupancy_chart: [], renovation_breakdown: [], rent_by_renovation: [], loss_to_lease: [],
    };
  }
}

module.exports = new RentRollAnalyticsService();
