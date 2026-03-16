# Just Deal Backend v2.0 — Rent Roll Capture Edition

Express.js + Prisma + Supabase PostgreSQL

## What's New in v2.0

Full **Rent Roll Capture** flow — matching RedIQ's upload → map → wizard → dashboard pipeline.

### New Endpoints

| Method | Path | Description |
|--------|------|-------------|
| POST | `/deals/:dealId/rent-roll/upload` | Upload Excel/CSV file |
| POST | `/deals/:dealId/rent-roll/:rrId/mapping` | Apply column mapping → create units |
| GET | `/deals/:dealId/rent-roll/:rrId/floorplans` | Get floor plan summary |
| PUT | `/deals/:dealId/rent-roll/:rrId/floorplans` | Update floor plan details |
| GET | `/deals/:dealId/rent-roll/:rrId/occupancy` | Get occupancy codes |
| PUT | `/deals/:dealId/rent-roll/:rrId/occupancy` | Update occupancy statuses |
| GET | `/deals/:dealId/rent-roll/:rrId/charges` | Get charge codes |
| PUT | `/deals/:dealId/rent-roll/:rrId/charges` | Update charge categories |
| PUT | `/deals/:dealId/rent-roll/:rrId/renovations` | Update renovation descriptions |
| PUT | `/deals/:dealId/rent-roll/:rrId/affordability` | Set affordable unit flags |
| POST | `/deals/:dealId/rent-roll/:rrId/finalize` | Finalize capture |
| GET | `/deals/:dealId/rent-roll/:rrId/dashboard` | Dashboard chart data |
| GET | `/deals/:dealId/rent-roll/:rrId/units` | All units for specific rent roll |
| GET | `/deals/:dealId/rent-roll/:rrId/floor-plan-summary` | Floor plan summary table |
| GET | `/deals/:dealId/rent-roll/:rrId` | Get single rent roll |
| DELETE | `/deals/:dealId/rent-roll/:rrId` | Delete rent roll |

### DB Changes (run migration first!)
```
supabase/migrations/002_rent_roll_capture.sql
```
Or via Prisma: `npm run db:push`

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Copy env file
cp .env.example .env
# Edit .env — set DATABASE_URL to your Supabase connection string

# 3. Run DB migration (Supabase SQL Editor or Prisma)
# Option A — Supabase SQL Editor: paste supabase/migrations/002_rent_roll_capture.sql
# Option B — Prisma push: npm run db:push

# 4. Generate Prisma client
npm run db:generate

# 5. Seed with demo data
npm run seed

# 6. Start server
npm run dev   # development (nodemon)
npm start     # production
```

## API Base URL
`http://localhost:3001/api/v1`

## Health check
`GET /api/v1/health`
