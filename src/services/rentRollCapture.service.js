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
      const data = batch.map((u) => {
        // ── Auto-extract beds/baths from floor_plan pattern "N/N.NN" ──────
        // Handles Excel files that have a single BD/BA column like "1/1.00"
        // mapped to floor_plan, with no separate beds/baths columns.
        let derivedBeds = u.bedrooms != null ? parseInt(u.bedrooms) : null;
        let derivedBaths = u.bathrooms != null ? parseFloat(u.bathrooms) : null;

        if (u.floor_plan) {
          const fpStr = String(u.floor_plan).trim();
          const fpMatch = fpStr.match(/^(\d+)\s*\/\s*([\d.]+)/);
          if (fpMatch) {
            // Only fill in what wasn't explicitly mapped
            if (derivedBeds == null || isNaN(derivedBeds)) {
              derivedBeds = parseInt(fpMatch[1], 10);
            }
            // parseFloat('1/1.00') = 1 in JS (stops at '/'), so baths from
            // a single BD/BA column is always wrong — always re-derive it.
            derivedBaths = parseFloat(fpMatch[2]);
          }
        }

        return {
          id: uuidv4(),
          rent_roll_id: rentRollId,
          unit_no: u.unit_no ? String(u.unit_no) : null,
          floor_plan: u.floor_plan ? String(u.floor_plan) : null,
          net_sqft: u.net_sqft != null ? parseInt(u.net_sqft) : null,
          bedrooms: derivedBeds != null && !isNaN(derivedBeds) ? derivedBeds : null,
          bathrooms: derivedBaths != null && !isNaN(derivedBaths) ? derivedBaths : null,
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
        };
      });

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
      this._isOccupied(u.occupancy_status)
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
  // 14. FLOOR PLAN SUMMARY  — v2 (supports all 4 report types + all rent modes)
  //
  // GET /deals/:dealId/rent-roll/:rentRollId/floor-plan-summary
  //
  // Query params:
  //   unitMixType  = floorplanname | unitmix | unitsize | floorplancode
  //   inPlaceType  = contractual | netEffective
  //
  // Every row ships ALL three pre-computed rent values so the frontend can
  // switch modes ($/unit, $ total, $/sf) without a second API call:
  //
  //   Mode "1" – $/unit  → avg_market_rent / occupied_market_rent / in_place_rent
  //   Mode "0" – $ total → market_rent_total / in_place_rent_total
  //   Mode "2" – $/sf    → market_rent_psf  / in_place_rent_psf
  // ─────────────────────────────────────────────────────────────────────────
  async getFloorPlanSummary(dealPk, rentRollId, query = {}) {
    const { unitMixType = 'floorplanname', inPlaceType = 'contractual' } = query;
    await this._getRentRoll(rentRollId, dealPk);

    // ── fetch all units we need ─────────────────────────────────────────────
    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      select: {
        floor_plan: true,
        bedrooms: true,
        bathrooms: true,
        net_sqft: true,
        market_rent: true,
        contractual_rent: true,
        net_effective_rent: true,
        occupancy_status: true,
      },
    });

    const rrMeta = await prisma.rentRoll.findUnique({
      where: { id: rentRollId }, select: { floorplan_meta: true },
    });
    const meta = rrMeta?.floorplan_meta || {};
    const useNetEff = inPlaceType === 'netEffective';

    // ── group units by the requested report type ────────────────────────────
    const grouped = {};
    for (const u of units) {
      const key  = this._fpGroupKey(u, unitMixType);
      const name = this._fpDisplayName(u, key, unitMixType, meta);

      if (!grouped[key]) {
        grouped[key] = {
          _key:     key,
          _name:    name,
          _rawCode: u.floor_plan || key,
          bedrooms: (['floorplanname','floorplancode','unitmix'].includes(unitMixType))
                      ? (u.bedrooms ?? null)
                      : null,
          bathrooms: (['floorplanname','floorplancode'].includes(unitMixType))
                      ? (u.bathrooms != null ? Number(u.bathrooms) : null)
                      : null,
          units: 0, occupied: 0, vacant: 0, non_rev: 0,
          tot_sqft: 0,
          // sums over ALL units
          sum_mkt_all:   0,
          // sums over OCCUPIED units only
          sum_mkt_occ:   0,
          sum_contr_occ: 0,
          sum_neff_occ:  0,
        };
      }

      const g = grouped[key];
      g.units++;
      g.tot_sqft    += Number(u.net_sqft)      || 0;
      g.sum_mkt_all += Number(u.market_rent)   || 0;

      if (this._isOccupied(u.occupancy_status)) {
        g.occupied++;
        g.sum_mkt_occ   += Number(u.market_rent)         || 0;
        g.sum_contr_occ += Number(u.contractual_rent)    || 0;
        g.sum_neff_occ  += Number(u.net_effective_rent)
                            || Number(u.contractual_rent) || 0;
      } else if (this._isVacant(u.occupancy_status)) {
        g.vacant++;
      } else {
        // notice, down, model, admin, etc. → non-revenue
        g.non_rev++;
      }
    }

    // ── helper: 6-decimal precision (matches RedIQ output) ─────────────────
    const r6 = (v) => Math.round(v * 1000000) / 1000000;

    // ── build per-group rows ────────────────────────────────────────────────
    const rows = Object.values(grouped)
      .sort((a, b) => {
        if (unitMixType === 'unitmix')  return (a.bedrooms ?? 0) - (b.bedrooms ?? 0);
        if (unitMixType === 'unitsize') {
          // Key is "sqft_531" — must strip prefix before parseInt
          const sfA = parseInt(a._key.replace('sqft_', ''), 10) || 0;
          const sfB = parseInt(b._key.replace('sqft_', ''), 10) || 0;
          return sfA - sfB;
        }
        return a._name.localeCompare(b._name);
      })
      .map((g) => {
        // per-unit averages
        const avg_sqft   = g.units    > 0 ? Math.round(g.tot_sqft      / g.units)    : 0;
        const avg_mkt    = g.units    > 0 ? g.sum_mkt_all  / g.units                 : 0;
        const occ_mkt    = g.occupied > 0 ? g.sum_mkt_occ  / g.occupied              : 0;
        const avg_contr  = g.occupied > 0 ? g.sum_contr_occ / g.occupied             : 0;
        const avg_neff   = g.occupied > 0 ? g.sum_neff_occ  / g.occupied             : 0;
        const in_place   = useNetEff  ? avg_neff : avg_contr;

        return {
          // identity
          floor_plan:            g._name,
          floor_plan_code:       g._rawCode,
          // unit info
          bedrooms:              g.bedrooms,
          bathrooms:             g.bathrooms,
          units:                 g.units,
          occupied:              g.occupied,
          vacant:                g.vacant,
          non_rev:               g.non_rev,
          occupancy_pct:         g.units > 0
                                   ? Math.round((g.occupied / g.units) * 10000) / 100
                                   : 0,
          avg_sqft,

          // ── Mode "1"  –  $/unit averages ───────────────────────────────
          avg_market_rent:       r6(avg_mkt),
          avg_contract_rent:     r6(in_place),   // ← alias kept for backward compat
          occupied_market_rent:  r6(occ_mkt),
          in_place_rent:         r6(in_place),

          // ── Mode "0"  –  $ totals ───────────────────────────────────────
          // All-units market total (NumUnits × avg)
          market_rent_total:     r6(avg_mkt   * g.units),
          // Occupied in-place total (OccupiedNumUnits × avg)
          in_place_rent_total:   r6(in_place  * g.occupied),

          // ── Mode "2"  –  $/sf ───────────────────────────────────────────
          market_rent_psf:       avg_sqft > 0 ? r6(avg_mkt  / avg_sqft) : 0,
          in_place_rent_psf:     avg_sqft > 0 ? r6(in_place / avg_sqft) : 0,
        };
      });

    // ── Total / Average row ─────────────────────────────────────────────────
    const totUnits   = rows.reduce((s, r) => s + r.units,    0);
    const totOcc     = rows.reduce((s, r) => s + r.occupied, 0);
    const totVac     = rows.reduce((s, r) => s + r.vacant,   0);
    const totNonRev  = rows.reduce((s, r) => s + r.non_rev,  0);
    const totSqft    = Object.values(grouped).reduce((s, g) => s + g.tot_sqft, 0);
    const avgSqftTot = totUnits > 0 ? Math.round(totSqft / totUnits) : 0;

    // Weighted averages (weighted by unit/occupied count to match RedIQ)
    const wAvgMkt   = totUnits > 0
      ? rows.reduce((s, r) => s + r.avg_market_rent      * r.units,    0) / totUnits
      : 0;
    const wOccMkt   = totOcc > 0
      ? rows.reduce((s, r) => s + r.occupied_market_rent * r.occupied, 0) / totOcc
      : 0;
    const wInPlace  = totOcc > 0
      ? rows.reduce((s, r) => s + r.in_place_rent        * r.occupied, 0) / totOcc
      : 0;
    const totMktTotal = rows.reduce((s, r) => s + r.market_rent_total,   0);
    const totIPTotal  = rows.reduce((s, r) => s + r.in_place_rent_total, 0);

    rows.push({
      floor_plan:            'Total / Average',
      floor_plan_code:       null,
      bedrooms:              null,
      bathrooms:             null,
      units:                 totUnits,
      occupied:              totOcc,
      vacant:                totVac,
      non_rev:               totNonRev,
      occupancy_pct:         totUnits > 0
                               ? Math.round((totOcc / totUnits) * 10000) / 100
                               : 0,
      avg_sqft:              avgSqftTot,
      avg_market_rent:       r6(wAvgMkt),
      avg_contract_rent:     r6(wInPlace),
      occupied_market_rent:  r6(wOccMkt),
      in_place_rent:         r6(wInPlace),
      market_rent_total:     r6(totMktTotal),
      in_place_rent_total:   r6(totIPTotal),
      market_rent_psf:       avgSqftTot > 0 ? r6(wAvgMkt  / avgSqftTot) : 0,
      in_place_rent_psf:     avgSqftTot > 0 ? r6(wInPlace / avgSqftTot) : 0,
    });

    return rows;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Helpers: floor plan grouping key + display name
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Returns the GROUP KEY used to bucket units together.
   *
   *  floorplanname  → raw floor_plan string  (e.g. "1/1.00")
   *  floorplancode  → same as above (code IS the key, name may differ in meta)
   *  unitmix        → "beds_N"  (groups all 1-bed, all 2-bed, etc.)
   *  unitsize       → "sqft_N"  (groups by exact sqft — matches RedIQ)
   */
  _fpGroupKey(unit, unitMixType) {
    switch (unitMixType) {
      case 'unitmix':       return `beds_${unit.bedrooms ?? 0}`;
      case 'unitsize':      return `sqft_${unit.net_sqft  ?? 0}`;
      case 'floorplancode': return unit.floor_plan || 'Unknown';
      default:              return unit.floor_plan || 'Unknown'; // floorplanname
    }
  }

  /**
   * Returns the human-readable label shown in the table's first column.
   *
   *  floorplanname  → looks up meta.floor_plan_name (set in wizard), falls back to code
   *  floorplancode  → raw code string (e.g. "1/1.00")
   *  unitmix        → "Studio" / "1 Bed" / "2 Bed" etc.
   *  unitsize       → "531 sf" / "661 sf" etc.
   */
  _fpDisplayName(unit, groupKey, unitMixType, meta) {
    switch (unitMixType) {
      case 'unitmix': {
        const b = unit.bedrooms ?? 0;
        return b === 0 ? 'Studio' : `${b} Bed`;
      }
      case 'unitsize':
        return `${unit.net_sqft ?? 0} sf`;
      case 'floorplancode':
        return unit.floor_plan || 'Unknown';
      default: {
        // floorplanname — respect wizard-renamed floor plans stored in meta
        const fpMeta = meta[groupKey] || {};
        return fpMeta.floor_plan_name || groupKey;
      }
    }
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
      this._isOccupied(u.occupancy_status)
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

  /**
   * Normalise raw occupancy code from ANY rent-roll format → canonical string.
   *
   * Handles every real-world variant we've seen:
   *   Yardi/MRI:  "Current", "Notice-Unrented", "Notice-Rented", "Vacant-Unrented", "Vacant-Rented"
   *   Generic:    "Occupied", "Vacant", "OCC", "VAC", "O", "V"
   *   Notice:     "NTV", "Notice", "N"
   *   Down/Model: "Down", "D", "Model", "Admin", "Employee"
   */
  _normalizeOccupancyStatus(code) {
    const c = (code || '').toLowerCase().trim();

    // ── Occupied variants ──────────────────────────────────────────────────
    if (c === 'occupied' || c === 'occ' || c === 'o' || c === 'current') return 'Occupied';

    // ── Vacant variants ────────────────────────────────────────────────────
    if (
      c === 'vacant' || c === 'vac' || c === 'v' ||
      c === 'vacant-unrented' || c === 'vacant-rented' ||
      c === 'unoccupied'
    ) return 'Vacant';

    // ── Notice variants ────────────────────────────────────────────────────
    if (
      c === 'notice' || c === 'ntv' || c === 'n' ||
      c === 'notice-unrented' || c === 'notice-rented' ||
      c.startsWith('ntv') || c.startsWith('notice')
    ) return 'Notice';

    // ── Down / Non-revenue variants ────────────────────────────────────────
    if (c === 'down' || c === 'd') return 'Down';
    if (c === 'model' || c === 'admin' || c === 'employee' || c === 'staff') return 'Model';

    return 'Vacant'; // safest default — treats unknown as unoccupied, not occupied
  }

  /**
   * Returns true if this occupancy status (raw or normalised) means "Occupied".
   * Use this everywhere instead of hardcoding === 'occupied'.
   */
  _isOccupied(status) {
    const c = (status || '').toLowerCase().trim();
    return (
      c === 'occupied' || c === 'occ' || c === 'o' || c === 'current'
    );
  }

  /**
   * Returns true if this occupancy status means "Vacant" (unoccupied but revenue-generating).
   */
  _isVacant(status) {
    const c = (status || '').toLowerCase().trim();
    return (
      c === 'vacant' || c === 'vac' || c === 'v' ||
      c === 'vacant-unrented' || c === 'vacant-rented' ||
      c === 'unoccupied'
    );
  }
}

module.exports = new RentRollCaptureService();
