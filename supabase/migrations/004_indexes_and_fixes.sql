-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 004: Performance Indexes + Minor Fixes
-- Run this in Supabase SQL Editor ONCE
-- ─────────────────────────────────────────────────────────────────────────────

-- Performance indexes for dashboard queries (all GROUP BY fields)
CREATE INDEX IF NOT EXISTS idx_rru_rent_roll_id
  ON public.rent_roll_units(rent_roll_id);

CREATE INDEX IF NOT EXISTS idx_rru_lease_end
  ON public.rent_roll_units(lease_end_date);

CREATE INDEX IF NOT EXISTS idx_rru_lease_start
  ON public.rent_roll_units(lease_start_date);

CREATE INDEX IF NOT EXISTS idx_rru_floor_plan
  ON public.rent_roll_units(floor_plan);

CREATE INDEX IF NOT EXISTS idx_rru_occupancy
  ON public.rent_roll_units(occupancy_status);

CREATE INDEX IF NOT EXISTS idx_rr_deal_pk
  ON public.rent_rolls(deal_pk);

CREATE INDEX IF NOT EXISTS idx_rr_report_date
  ON public.rent_rolls(report_date DESC);

-- Anomaly table (already created in 003 — safe to re-run due to IF NOT EXISTS)
CREATE TABLE IF NOT EXISTS public.rent_roll_anomalies (
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  rent_roll_id uuid NOT NULL,
  unit_id      uuid NOT NULL,
  anomaly_type text NOT NULL,
  message      text NOT NULL,
  severity     text NOT NULL DEFAULT 'warning',
  created_at   timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT rent_roll_anomalies_pkey PRIMARY KEY (id),
  CONSTRAINT rent_roll_anomalies_rent_roll_id_fkey
    FOREIGN KEY (rent_roll_id) REFERENCES public.rent_rolls(id) ON DELETE CASCADE,
  CONSTRAINT rent_roll_anomalies_unit_id_fkey
    FOREIGN KEY (unit_id) REFERENCES public.rent_roll_units(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_rra_rent_roll_id
  ON public.rent_roll_anomalies(rent_roll_id);

-- Add processing_status and floorplan_meta if migration 002 wasn't run
ALTER TABLE public.rent_rolls
  ADD COLUMN IF NOT EXISTS processing_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS floorplan_meta jsonb NOT NULL DEFAULT '{}';

ALTER TABLE public.rent_roll_units
  ADD COLUMN IF NOT EXISTS rent_escalations jsonb NOT NULL DEFAULT '[]';

-- Add rent_roll_uploads table if migration 002 wasn't run
CREATE TABLE IF NOT EXISTS public.rent_roll_uploads (
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  rent_roll_id uuid NOT NULL UNIQUE,
  raw_headers  jsonb NOT NULL DEFAULT '[]',
  raw_rows     jsonb NOT NULL DEFAULT '[]',
  column_map   jsonb NOT NULL DEFAULT '{}',
  total_units  integer,
  uploaded_at  timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT rent_roll_uploads_pkey PRIMARY KEY (id),
  CONSTRAINT rent_roll_uploads_rent_roll_id_fkey
    FOREIGN KEY (rent_roll_id) REFERENCES public.rent_rolls(id) ON DELETE CASCADE
);

