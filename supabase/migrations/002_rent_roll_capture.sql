-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 002: Rent Roll Capture Phase
-- Adds: processing_status + floorplan_meta to rent_rolls
--       rent_roll_uploads table for raw file storage
-- ─────────────────────────────────────────────────────────────────────────────

-- 1. Extend rent_rolls with capture-phase columns
ALTER TABLE public.rent_rolls
  ADD COLUMN IF NOT EXISTS processing_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS floorplan_meta jsonb NOT NULL DEFAULT '{}';

-- 2. Validate processing_status values
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'rent_rolls_processing_status_check'
  ) THEN
    ALTER TABLE public.rent_rolls
      ADD CONSTRAINT rent_rolls_processing_status_check
      CHECK (processing_status = ANY (ARRAY[
        'pending','uploaded','mapped','reviewing','complete'
      ]));
  END IF;
END $$;

-- 3. Table: rent_roll_uploads
CREATE TABLE IF NOT EXISTS public.rent_roll_uploads (
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  rent_roll_id uuid NOT NULL,
  raw_headers  jsonb NOT NULL DEFAULT '[]',
  raw_rows     jsonb NOT NULL DEFAULT '[]',
  column_map   jsonb NOT NULL DEFAULT '{}',
  total_units  integer,
  uploaded_at  timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT rent_roll_uploads_pkey PRIMARY KEY (id),
  CONSTRAINT rent_roll_uploads_rent_roll_id_key UNIQUE (rent_roll_id),
  CONSTRAINT rent_roll_uploads_rent_roll_id_fkey
    FOREIGN KEY (rent_roll_id)
    REFERENCES public.rent_rolls(id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_rent_roll_uploads_rent_roll_id
  ON public.rent_roll_uploads (rent_roll_id);

CREATE INDEX IF NOT EXISTS idx_rent_rolls_processing_status
  ON public.rent_rolls (processing_status);

-- 4. Add rent_escalations to rent_roll_units if missing
ALTER TABLE public.rent_roll_units
  ADD COLUMN IF NOT EXISTS rent_escalations jsonb NOT NULL DEFAULT '[]';
