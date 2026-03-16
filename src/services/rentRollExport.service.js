/**
 * Rent Roll Export Service
 * Generates an Excel file (.xlsx) from rent roll units using SheetJS.
 */
const XLSX = require('xlsx');
const { prisma } = require('../config/database');
const AppError = require('../utils/AppError');

class RentRollExportService {

  async exportToExcel(dealPk, rentRollId) {
    // Verify rent roll belongs to this deal
    const rr = await prisma.rentRoll.findFirst({
      where: { id: rentRollId, deal_pk: dealPk },
      include: { deal: { select: { deal_name: true, deal_id: true } } },
    });
    if (!rr) throw AppError.notFound('Rent roll not found');

    const units = await prisma.rentRollUnit.findMany({
      where: { rent_roll_id: rentRollId },
      orderBy: { unit_no: 'asc' },
    });

    const reportDate = rr.report_date
      ? new Date(rr.report_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
      : 'Unknown Date';

    // Build header row
    const headers = [
      'Unit No', 'Floor Plan', 'Net SF', 'Bedrooms', 'Bathrooms',
      'Unit Type', 'Lease Type', 'Renovation Status', 'Occupancy Status',
      'Market Rent', 'Contractual Rent', 'Recurring Concessions',
      'Net Effective Rent', 'Lease Start', 'Lease End',
      'Move In', 'Move Out', 'Tenant Name', 'Lease Term (mo)',
    ];

    const rows = units.map((u) => [
      u.unit_no || '',
      u.floor_plan || '',
      u.net_sqft != null ? Number(u.net_sqft) : '',
      u.bedrooms != null ? Number(u.bedrooms) : '',
      u.bathrooms != null ? Number(u.bathrooms) : '',
      u.unit_type || '',
      u.lease_type || '',
      u.renovation_status || '',
      u.occupancy_status || '',
      u.market_rent != null ? Number(u.market_rent) : '',
      u.contractual_rent != null ? Number(u.contractual_rent) : '',
      u.recurring_concessions != null ? Number(u.recurring_concessions) : '',
      u.net_effective_rent != null ? Number(u.net_effective_rent) : '',
      u.lease_start_date ? new Date(u.lease_start_date).toLocaleDateString('en-US') : '',
      u.lease_end_date ? new Date(u.lease_end_date).toLocaleDateString('en-US') : '',
      u.move_in_date ? new Date(u.move_in_date).toLocaleDateString('en-US') : '',
      u.move_out_date ? new Date(u.move_out_date).toLocaleDateString('en-US') : '',
      u.tenant_name || '',
      u.lease_term_months != null ? Number(u.lease_term_months) : '',
    ]);

    // Build worksheet
    const wsData = [headers, ...rows];
    const ws = XLSX.utils.aoa_to_sheet(wsData);

    // Column widths
    ws['!cols'] = [
      { wch: 10 }, { wch: 14 }, { wch: 8 }, { wch: 10 }, { wch: 8 },
      { wch: 14 }, { wch: 14 }, { wch: 18 }, { wch: 14 },
      { wch: 13 }, { wch: 16 }, { wch: 20 },
      { wch: 18 }, { wch: 12 }, { wch: 12 },
      { wch: 12 }, { wch: 12 }, { wch: 22 }, { wch: 16 },
    ];

    // Style header row (bold)
    const headerRange = XLSX.utils.decode_range(ws['!ref']);
    for (let c = headerRange.s.c; c <= headerRange.e.c; c++) {
      const cellRef = XLSX.utils.encode_cell({ r: 0, c });
      if (ws[cellRef]) {
        ws[cellRef].s = { font: { bold: true }, fill: { fgColor: { rgb: 'D6E4F0' } } };
      }
    }

    // Build workbook
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Rent Roll');

    // Summary sheet
    const summaryData = [
      ['Property', rr.deal?.deal_name || 'Unknown'],
      ['Deal ID', rr.deal?.deal_id || ''],
      ['Report Date', reportDate],
      ['Total Units', rr.total_units || units.length],
      ['Occupied Units', rr.occupied_units || 0],
      ['Occupancy %', rr.occupancy_pct ? `${Number(rr.occupancy_pct).toFixed(1)}%` : ''],
      ['Has Anomalies', rr.has_anomalies ? 'Yes' : 'No'],
      ['Processing Status', rr.processing_status || ''],
    ];
    const wsSummary = XLSX.utils.aoa_to_sheet(summaryData);
    wsSummary['!cols'] = [{ wch: 20 }, { wch: 30 }];
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

    // Generate buffer
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const filename = `rent-roll-${rr.deal?.deal_id || 'export'}-${reportDate.replace(/[^a-zA-Z0-9]/g, '-')}.xlsx`;

    return { buffer, filename };
  }
}

module.exports = new RentRollExportService();
