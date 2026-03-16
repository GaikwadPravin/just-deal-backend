-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 003: Rent Roll Anomalies Table
-- Run this in Supabase SQL Editor
-- ─────────────────────────────────────────────────────────────────────────────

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

CREATE INDEX IF NOT EXISTS idx_rent_roll_anomalies_rent_roll_id
  ON public.rent_roll_anomalies (rent_roll_id);

CREATE INDEX IF NOT EXISTS idx_rent_roll_anomalies_severity
  ON public.rent_roll_anomalies (severity);
