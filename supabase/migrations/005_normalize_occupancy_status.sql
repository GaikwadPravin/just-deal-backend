-- ============================================================
-- Migration 005: Normalize occupancy_status values in DB
--
-- Fixes data already ingested with raw vendor-specific codes.
-- Run ONCE after deploying the updated backend.
-- Safe to re-run (idempotent via CASE logic).
-- ============================================================

UPDATE rent_roll_units
SET occupancy_status = CASE
  -- Yardi / MRI "Current" → Occupied
  WHEN LOWER(TRIM(occupancy_status)) = 'current'             THEN 'Occupied'

  -- Vacant variants
  WHEN LOWER(TRIM(occupancy_status)) = 'vacant-unrented'     THEN 'Vacant'
  WHEN LOWER(TRIM(occupancy_status)) = 'vacant-rented'       THEN 'Vacant'
  WHEN LOWER(TRIM(occupancy_status)) = 'unoccupied'          THEN 'Vacant'
  WHEN LOWER(TRIM(occupancy_status)) = 'vac'                 THEN 'Vacant'
  WHEN LOWER(TRIM(occupancy_status)) = 'v'                   THEN 'Vacant'

  -- Notice variants
  WHEN LOWER(TRIM(occupancy_status)) = 'notice-unrented'     THEN 'Notice'
  WHEN LOWER(TRIM(occupancy_status)) = 'notice-rented'       THEN 'Notice'
  WHEN LOWER(TRIM(occupancy_status)) = 'ntv'                 THEN 'Notice'
  WHEN LOWER(TRIM(occupancy_status)) = 'n'                   THEN 'Notice'

  -- Down / Non-revenue variants
  WHEN LOWER(TRIM(occupancy_status)) = 'down'                THEN 'Down'
  WHEN LOWER(TRIM(occupancy_status)) = 'model'               THEN 'Model'
  WHEN LOWER(TRIM(occupancy_status)) = 'admin'               THEN 'Model'
  WHEN LOWER(TRIM(occupancy_status)) = 'employee'            THEN 'Model'

  -- Already canonical — leave untouched
  ELSE occupancy_status
END
WHERE occupancy_status IS NOT NULL
  AND occupancy_status NOT IN ('Occupied', 'Vacant', 'Notice', 'Down', 'Model');

-- ============================================================
-- Also fix baths = 1 where floor_plan looks like "N/N.NN"
-- and baths was parsed incorrectly as NULL or the bed count.
-- ============================================================
UPDATE rent_roll_units
SET bathrooms = CAST(
  SPLIT_PART(floor_plan, '/', 2) AS NUMERIC
)
WHERE
  floor_plan ~ '^\d+\/[\d.]+$'          -- matches "1/1.00", "2/2.50", etc.
  AND (
    bathrooms IS NULL
    OR bathrooms = CAST(SPLIT_PART(floor_plan, '/', 1) AS NUMERIC)  -- was set to beds value
  );

-- Verify results
SELECT
  occupancy_status,
  COUNT(*) as unit_count
FROM rent_roll_units
GROUP BY occupancy_status
ORDER BY unit_count DESC;
