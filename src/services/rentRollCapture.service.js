/**
 * Rent Roll Capture Service
 * Handles the full capture flow:
 *   upload → mapping → wizard steps → finalize → dashboard
 */
const { prisma } = require('../config/database');
const AppError = require('../utils/AppError');
const { parseRentRollFile, applyMapping } = require('../utils/excelParser');
const { v4: uuidv4 } = require('uuid');

class RentRollCaptureService {

  // ─────────────────────────────────────────────────────────────────────────
  // 1. UPLOAD
  // POST /deals/:dealId/rent-roll/upload
  // ─────────────────────────────────────────────────────────────────────────
  async upload(dealPk, fileBuffer, originalname, totalUnitsHint, userId) {
    // Verify deal exists
    const deal = await prisma.deal.findUnique({ where: { id: dealPk }, select: { id: true } });
    if (!deal) throw AppError.notFound('Deal not found');

    // Parse Excel/CSV
    const { headers, rows, rowCount, preview } = parseRentRollFile(fileBuffer, originalname);

    if (!headers.length) throw AppError.badRequest('Could not detect column headers in file');
    if (!rowCount) throw AppError.badRequest('File has no data rows');

    // Create rent_roll header with processing_status = 'uploaded'
    const reportDate = new Date();
    reportDate.setDate(1); // default to 1st of current month

    const rentRoll = await prisma.rentRoll.create({
      data: {
        deal_pk: dealPk,
        report_date: reportDate,
        uploaded_by_user_id: userId || null,
        processing_status: 'uploaded',
        total_units: totalUnitsHint || rowCount,
      },
    });

    // Store raw rows (cap at 5000 for safety)
    await prisma.rentRollUpload.create({
      data: {
        rent_roll_id: rentRoll.id,
        raw_headers: headers,
        raw_rows: rows.slice(0, 5000),
        total_units: totalUnitsHint || rowCount,
      },
    });

    return {
      rent_roll_id: rentRoll.id,
      headers,
      row_count: rowCount,
      preview,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 2. SAVE MAPPING → create rent_roll_units
  // POST /deals/:dealId/rent-roll/:rentRollId/mapping
  // ─────────────────────────────────────────────────────────────────────────
  async saveMapping(dealPk, rentRollId, mapping) {
    const rr = await this._getRentRoll(rentRollId, dealPk);

    const upload = await prisma.rentRollUpload.findUnique({
      where: { rent_roll_id: rentRollId },
    });
    if (!upload) throw AppError.notFound('No upload data found. Please re-upload the file.');

    const rawRows = upload.raw_rows;
    if (!rawRows || !rawRows.length) throw AppError.badRequest('No raw rows to process');

    // Delete any existing units for this rent roll (re-map scenario)
    await prisma.rentRollUnit.deleteMany({ where: { rent_roll_id: rentRollId } });

    // Apply mapping
    const allMappedUnits = applyMapping(rawRows, mapping);

    // Safety net: filter out garbage rows by validating unit_no.
    // Catches any property headers, summary rows, or total rows that
    // bypassed the excelParser filter (e.g. rows uploaded before the fix).
    // Valid unit numbers are short (≤15 chars) and don't contain
    // keywords like "units", "total", "occupied", "%".
    const unitNoHeader = mapping['unit_no'];
    const mappedUnits = unitNoHeader
      ? allMappedUnits.filter((u) => {
          if (u.unit_no == null) return false;
          const s = String(u.unit_no).trim();
          if (s.length === 0 || s.length > 15) return false;
          if (/units?|total|occupied|%/i.test(s)) return false;
          return true;
        })
      : allMappedUnits;

    // Bulk insert units
    let created = 0;
    const BATCH = 500;
    for (let i = 0; i < mappedUnits.length; i += BATCH) {
      const batch = mappedUnits.slice(i, i + BATCH);
      const data = batch.map((u) => ({
        id: uuidv4(),
        rent_roll_id: rentRollId,
        unit_no: u.unit_no ? String(u.unit_no) : null,
        floor_plan: u.floor_plan ? String(u.floor_plan) : null,
        net_sqft: u.net_sqft != null ? parseInt(u.net_sqft) : null,
        bedrooms: u.bedrooms != null ? parseInt(u.bedrooms) : null,
        bathrooms: u.bathrooms != null ? parseFloat(u.bathrooms) : null,
        unit_type: u.unit_type || null,
        lease_type: u.lease_type || null,
        renovation_status: u.renovation_status || null,
        occupancy_status: u.occupancy_status ? String(u.occupancy_status) : null,
        market_rent: u.market_rent != null ? parseFloat(u.market_rent) : null,
        contractual_rent: u.contractual_rent != null ? parseFloat(u.contractual_rent) : null,
        recurring_concessions: u.recurring_concessions != null ? parseFloat(u.recurring_concessions) : null,
        net_effective_rent: u.net_effective_rent != null
          ? parseFloat(u.net_effective_rent)
          : (u.contractual_rent != null ? parseFloat(u.contractual_rent) : null),
        lease_start_date: u.lease_start_date ? new Date(u.lease_start_date) : null,
        lease_end_date: u.lease_end_date ? new Date(u.lease_end_date) : null,
        move_in_date: u.move_in_date ? new Date(u.move_in_date) : null,
        move_out_date: u.move_out_date ? new Date(u.move_out_date) : null,
        tenant_name: u.tenant_name ? String(u.tenant_name) : null,
        lease_term_months: u.lease_term_months != null ? parseInt(u.lease_term_months) : null,
      }));

      await prisma.rentRollUnit.createMany({ data });
      created += batch.length;
    }

    // Compute summary stats
    const stats = await this._computeStats(rentRollId);

    // Update rent_roll status + summary
    await prisma.rentRoll.update({
      where: { id: rentRollId },
      data: {
        processing_status: 'mapped',
        total_units: stats.total,
        occupied_units: stats.occupied,
        occupancy_pct: stats.total > 0 ? (stats.occupied / stats.total) * 100 : 0,
      },
    });

    // Save mapping for reference
    await prisma.rentRollUpload.update({
      where: { rent_roll_id: rentRollId },
      data: { column_map: mapping },
    });

    return { units_created: created };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 3. FLOOR PLANS — GET (derived from units)
  // GET /deals/:dealId/rent-roll/:rentRollId/floorplans
  // ─────────────────────────────────────────────────────────────────────────
  async getFloorplans(dealPk, rentRollId) {
    await this._getRentRoll(rentRollId, dealPk);

    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      select: {
        floor_plan: true, bedrooms: true, bathrooms: true,
        net_sqft: true, market_rent: true, contractual_rent: true,
        unit_type: true,
      },
    });

    // Get stored floorplan names from rent roll metadata
    const rrMeta = await prisma.rentRoll.findUnique({
      where: { id: rentRollId },
      select: { floorplan_meta: true },
    });
    const meta = rrMeta?.floorplan_meta || {};

    const grouped = {};
    for (const u of units) {
      const key = u.floor_plan || 'Unknown';
      if (!grouped[key]) {
        grouped[key] = {
          floor_plan_code: key,
          unit_type: u.unit_type || 'Residential',
          bedrooms: u.bedrooms,
          bathrooms: u.bathrooms ? Number(u.bathrooms) : null,
          units: 0,
          total_sqft: 0,
          total_market_rent: 0,
          floor_plan_name: meta[key]?.floor_plan_name || key,
        };
      }
      grouped[key].units++;
      grouped[key].total_sqft += u.net_sqft || 0;
      grouped[key].total_market_rent += Number(u.market_rent) || 0;
    }

    return Object.values(grouped).map((fp) => ({
      floor_plan_code: fp.floor_plan_code,
      unit_type: fp.unit_type,
      bedrooms: fp.bedrooms,
      bathrooms: fp.bathrooms,
      units: fp.units,
      net_sqft: fp.units > 0 ? Math.round(fp.total_sqft / fp.units) : 0,
      market_rent: fp.units > 0 ? Math.round(fp.total_market_rent / fp.units) : 0,
      floor_plan_name: fp.floor_plan_name,
    }));
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 4. FLOOR PLANS — UPDATE
  // PUT /deals/:dealId/rent-roll/:rentRollId/floorplans
  // ─────────────────────────────────────────────────────────────────────────
  async updateFloorplans(dealPk, rentRollId, floorplans) {
    await this._getRentRoll(rentRollId, dealPk);

    // Build metadata object for names
    const metaUpdates = {};

    for (const fp of floorplans) {
      const code = fp.floor_plan_code;
      metaUpdates[code] = { floor_plan_name: fp.floor_plan_name || code };

      // Update all units with this floor plan code
      const updateData = {};
      if (fp.unit_type) updateData.unit_type = fp.unit_type;
      if (fp.bedrooms != null) updateData.bedrooms = parseInt(fp.bedrooms);
      if (fp.bathrooms != null) updateData.bathrooms = parseFloat(fp.bathrooms);

      if (Object.keys(updateData).length > 0) {
        await prisma.rentRollUnit.updateMany({
          where: { rent_roll_id: rentRollId, floor_plan: code },
          data: updateData,
        });
      }
    }

    // Merge into existing meta
    const existing = await prisma.rentRoll.findUnique({
      where: { id: rentRollId }, select: { floorplan_meta: true },
    });
    const merged = { ...(existing?.floorplan_meta || {}), ...metaUpdates };

    await prisma.rentRoll.update({
      where: { id: rentRollId },
      data: { floorplan_meta: merged, processing_status: 'reviewing' },
    });

    return { updated: floorplans.length };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 5. OCCUPANCY — GET (unique occupancy codes from units)
  // GET /deals/:dealId/rent-roll/:rentRollId/occupancy
  // ─────────────────────────────────────────────────────────────────────────
  async getOccupancy(dealPk, rentRollId) {
    await this._getRentRoll(rentRollId, dealPk);

    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      select: { occupancy_status: true, contractual_rent: true },
    });

    const grouped = {};
    for (const u of units) {
      const code = u.occupancy_status || 'Unknown';
      if (!grouped[code]) {
        grouped[code] = {
          occupancy_code: code,
          total_units: 0,
          total_charges: 0,
          occupancy_status: this._normalizeOccupancyStatus(code),
        };
      }
      grouped[code].total_units++;
      grouped[code].total_charges += Number(u.contractual_rent) || 0;
    }

    return Object.values(grouped).map((o) => ({
      ...o,
      total_charges: Math.round(o.total_charges),
    }));
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 6. OCCUPANCY — UPDATE
  // PUT /deals/:dealId/rent-roll/:rentRollId/occupancy
  // ─────────────────────────────────────────────────────────────────────────
  async updateOccupancy(dealPk, rentRollId, occupancy) {
    await this._getRentRoll(rentRollId, dealPk);

    for (const occ of occupancy) {
      await prisma.rentRollUnit.updateMany({
        where: { rent_roll_id: rentRollId, occupancy_status: occ.occupancy_code },
        data: { occupancy_status: occ.occupancy_status },
      });
    }

    // Recompute stats
    const stats = await this._computeStats(rentRollId);
    await prisma.rentRoll.update({
      where: { id: rentRollId },
      data: {
        occupied_units: stats.occupied,
        occupancy_pct: stats.total > 0 ? (stats.occupied / stats.total) * 100 : 0,
      },
    });

    return { updated: occupancy.length };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 7. CHARGES — GET (derived: group by floor plan / lease type as charge codes)
  // GET /deals/:dealId/rent-roll/:rentRollId/charges
  // ─────────────────────────────────────────────────────────────────────────
  async getCharges(dealPk, rentRollId) {
    await this._getRentRoll(rentRollId, dealPk);

    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      select: {
        floor_plan: true, unit_type: true,
        contractual_rent: true, recurring_concessions: true,
        net_effective_rent: true, market_rent: true,
      },
    });

    // Group by floor_plan as the "charge code"
    const grouped = {};
    for (const u of units) {
      const code = u.floor_plan || u.unit_type || 'Base Rent';
      if (!grouped[code]) {
        grouped[code] = {
          charge_code: code,
          total_amount: 0,
          charge_category: 'Contractual Rent',
        };
      }
      grouped[code].total_amount += Number(u.contractual_rent) || 0;
    }

    // Add concessions as separate row if any
    const totalConcessions = units.reduce((s, u) => s + (Number(u.recurring_concessions) || 0), 0);
    if (totalConcessions > 0) {
      grouped['CONCESSION'] = {
        charge_code: 'CONCESSION',
        total_amount: Math.round(totalConcessions),
        charge_category: 'Concession',
      };
    }

    return Object.values(grouped).map((c) => ({
      ...c,
      total_amount: Math.round(c.total_amount),
    }));
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 8. CHARGES — UPDATE
  // PUT /deals/:dealId/rent-roll/:rentRollId/charges
  // ─────────────────────────────────────────────────────────────────────────
  async updateCharges(dealPk, rentRollId, charges) {
    await this._getRentRoll(rentRollId, dealPk);
    // Store charge categories in floorplan_meta
    const existing = await prisma.rentRoll.findUnique({
      where: { id: rentRollId }, select: { floorplan_meta: true },
    });
    const meta = existing?.floorplan_meta || {};
    meta._charges = charges;
    await prisma.rentRoll.update({
      where: { id: rentRollId }, data: { floorplan_meta: meta },
    });
    return { updated: charges.length };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 9. RENOVATIONS — UPDATE
  // PUT /deals/:dealId/rent-roll/:rentRollId/renovations
  // ─────────────────────────────────────────────────────────────────────────
  async updateRenovations(dealPk, rentRollId, renovations) {
    await this._getRentRoll(rentRollId, dealPk);

    for (const r of renovations) {
      await prisma.rentRollUnit.updateMany({
        where: { rent_roll_id: rentRollId, floor_plan: r.floor_plan_code },
        data: { renovation_status: r.renovation_description },
      });
    }
    return { updated: renovations.length };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 10. AFFORDABILITY — UPDATE
  // PUT /deals/:dealId/rent-roll/:rentRollId/affordability
  // ─────────────────────────────────────────────────────────────────────────
  async updateAffordability(dealPk, rentRollId, hasAffordable, leaseTypes) {
    await this._getRentRoll(rentRollId, dealPk);

    if (hasAffordable && leaseTypes && leaseTypes.length > 0) {
      for (const lt of leaseTypes) {
        await prisma.rentRollUnit.updateMany({
          where: { rent_roll_id: rentRollId, floor_plan: lt.floor_plan_code },
          data: { lease_type: lt.lease_type },
        });
      }
    }

    const meta = (await prisma.rentRoll.findUnique({
      where: { id: rentRollId }, select: { floorplan_meta: true },
    }))?.floorplan_meta || {};
    meta._has_affordable = hasAffordable;

    await prisma.rentRoll.update({
      where: { id: rentRollId }, data: { floorplan_meta: meta },
    });

    return { updated: true };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 11. FINALIZE
  // POST /deals/:dealId/rent-roll/:rentRollId/finalize
  // ─────────────────────────────────────────────────────────────────────────
  async finalize(dealPk, rentRollId) {
    await this._getRentRoll(rentRollId, dealPk);

    // Detect anomalies: units missing occupancy_status or unit_no
    const anomalyCount = await prisma.rentRollUnit.count({
      where: {
        rent_roll_id: rentRollId,
        OR: [
          { occupancy_status: null },
          { unit_no: null },
          { market_rent: null },
        ],
      },
    });

    const stats = await this._computeStats(rentRollId);

    const updated = await prisma.rentRoll.update({
      where: { id: rentRollId },
      data: {
        processing_status: 'complete',
        has_anomalies: anomalyCount > 0,
        total_units: stats.total,
        occupied_units: stats.occupied,
        occupancy_pct: stats.total > 0 ? (stats.occupied / stats.total) * 100 : 0,
      },
    });

    return {
      rent_roll_id: rentRollId,
      processing_status: 'complete',
      has_anomalies: anomalyCount > 0,
      anomaly_count: anomalyCount,
      total_units: stats.total,
      occupied_units: stats.occupied,
      occupancy_pct: updated.occupancy_pct,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 12. DASHBOARD DATA
  // GET /deals/:dealId/rent-roll/:rentRollId/dashboard
  // ─────────────────────────────────────────────────────────────────────────
  async getDashboard(dealPk, rentRollId) {
    await this._getRentRoll(rentRollId, dealPk);

    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      select: {
        unit_type: true, lease_type: true,
        renovation_status: true, occupancy_status: true,
      },
    });

    const unitTypeCounts = this._groupCount(units, 'unit_type', 'Unknown');
    const leaseTypeCounts = this._groupCount(units, 'lease_type', 'Market Rate');
    const renovationCounts = this._groupCount(units, 'renovation_status', 'Unrenovated');

    const occupied = units.filter((u) =>
      u.occupancy_status?.toLowerCase() === 'occupied'
    ).length;

    return {
      unit_types: unitTypeCounts,
      lease_types: leaseTypeCounts,
      renovation_status: renovationCounts,
      total_units: units.length,
      occupied,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 13. UNITS — all units for a specific rent roll
  // GET /deals/:dealId/rent-roll/:rentRollId/units
  // ─────────────────────────────────────────────────────────────────────────
  async getUnits(dealPk, rentRollId, query = {}) {
    await this._getRentRoll(rentRollId, dealPk);

    const where = { rent_roll_id: rentRollId };
    if (query.occupancy_status) where.occupancy_status = query.occupancy_status;
    if (query.floor_plan) {
      where.floor_plan = { contains: query.floor_plan, mode: 'insensitive' };
    }
    if (query.search) {
      where.OR = [
        { unit_no: { contains: query.search, mode: 'insensitive' } },
        { tenant_name: { contains: query.search, mode: 'insensitive' } },
        { floor_plan: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const page = Math.max(1, parseInt(query.page) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(query.limit) || 200));
    const skip = (page - 1) * limit;

    const [units, total] = await Promise.all([
      prisma.rentRollUnit.findMany({
        where,
        skip,
        take: limit,
        orderBy: { unit_no: 'asc' },
      }),
      prisma.rentRollUnit.count({ where }),
    ]);

    return { data: units, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 14. FLOOR PLAN SUMMARY
  // GET /deals/:dealId/rent-roll/:rentRollId/floor-plan-summary
  // ─────────────────────────────────────────────────────────────────────────
  async getFloorPlanSummary(dealPk, rentRollId) {
    await this._getRentRoll(rentRollId, dealPk);

    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      select: {
        floor_plan: true, bedrooms: true, bathrooms: true,
        net_sqft: true, market_rent: true, contractual_rent: true,
        occupancy_status: true,
      },
    });

    const rrMeta = await prisma.rentRoll.findUnique({
      where: { id: rentRollId }, select: { floorplan_meta: true },
    });
    const meta = rrMeta?.floorplan_meta || {};

    const grouped = {};
    for (const u of units) {
      const key = u.floor_plan || 'Unknown';
      if (!grouped[key]) {
        const fpMeta = meta[key] || {};
        grouped[key] = {
          floor_plan: fpMeta.floor_plan_name || key,
          bedrooms: u.bedrooms,
          bathrooms: u.bathrooms ? Number(u.bathrooms) : null,
          units: 0, occupied: 0, vacant: 0,
          total_sqft: 0, total_market: 0, total_contract: 0,
        };
      }
      grouped[key].units++;
      const occ = u.occupancy_status?.toLowerCase();
      if (occ === 'occupied') grouped[key].occupied++;
      else grouped[key].vacant++;
      grouped[key].total_sqft += u.net_sqft || 0;
      grouped[key].total_market += Number(u.market_rent) || 0;
      grouped[key].total_contract += Number(u.contractual_rent) || 0;
    }

    return Object.values(grouped).map((fp) => ({
      floor_plan: fp.floor_plan,
      bedrooms: fp.bedrooms,
      bathrooms: fp.bathrooms,
      units: fp.units,
      occupied: fp.occupied,
      vacant: fp.vacant,
      occupancy_pct: fp.units > 0 ? Math.round((fp.occupied / fp.units) * 1000) / 10 : 0,
      avg_sqft: fp.units > 0 ? Math.round(fp.total_sqft / fp.units) : 0,
      avg_market_rent: fp.units > 0 ? Math.round(fp.total_market / fp.units) : 0,
      avg_contract_rent: fp.units > 0 ? Math.round(fp.total_contract / fp.units) : 0,
    }));
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 15. GET SINGLE RENT ROLL
  // GET /deals/:dealId/rent-roll/:rentRollId
  // ─────────────────────────────────────────────────────────────────────────
  async getById(dealPk, rentRollId) {
    return this._getRentRoll(rentRollId, dealPk);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 16. DELETE RENT ROLL
  // DELETE /deals/:dealId/rent-roll/:rentRollId
  // ─────────────────────────────────────────────────────────────────────────
  async delete(dealPk, rentRollId) {
    await this._getRentRoll(rentRollId, dealPk);
    // Delete in order: anomalies → units → upload → rent_roll
    await prisma.rentRollAnomaly.deleteMany({ where: { rent_roll_id: rentRollId } });
    await prisma.rentRollUnit.deleteMany({ where: { rent_roll_id: rentRollId } });
    await prisma.rentRollUpload.deleteMany({ where: { rent_roll_id: rentRollId } });
    await prisma.rentRoll.delete({ where: { id: rentRollId } });
    return { id: rentRollId, deleted: true };
  }

  // ─────────────────────────────────────────────────────────────────────────
  // PRIVATE HELPERS
  // ─────────────────────────────────────────────────────────────────────────
  async _getRentRoll(rentRollId, dealPk) {
    const rr = await prisma.rentRoll.findFirst({
      where: { id: rentRollId, deal_pk: dealPk },
    });
    if (!rr) throw AppError.notFound(`Rent roll ${rentRollId} not found for this deal`);
    return rr;
  }

  async _computeStats(rentRollId) {
    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      select: { occupancy_status: true },
    });
    const total = units.length;
    const occupied = units.filter((u) =>
      u.occupancy_status?.toLowerCase() === 'occupied'
    ).length;
    return { total, occupied };
  }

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

  _normalizeOccupancyStatus(code) {
    const c = (code || '').toLowerCase();
    if (c === 'occupied' || c === 'occ' || c === 'o') return 'Occupied';
    if (c === 'vacant' || c === 'vac' || c === 'v') return 'Vacant';
    if (c === 'notice' || c === 'ntv' || c === 'n') return 'Notice';
    if (c === 'down' || c === 'd') return 'Down';
    return 'Vacant'; // safe default
  }
}

module.exports = new RentRollCaptureService();
