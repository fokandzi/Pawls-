-- 015: dog_profiles columns on a database built from migrations alone.
--
-- 001_auth_foundation creates dog_profiles as a one-column stub (id), so the
-- full CREATE TABLE IF NOT EXISTS in 002_schema_foundation is a no-op on a
-- fresh database and POST /match/create fails with 42703 (owner_name missing).
-- Production is unaffected (its table predates the migrations), so every
-- statement below is ADD COLUMN IF NOT EXISTS: a no-op there, and on a fresh
-- database it adds the 002 columns. NOT NULL is not re-imposed here, because
-- ALTER ... ADD COLUMN NOT NULL fails on a table that already has rows; the
-- handler validates these fields before insert.

ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS owner_name TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS dog_name TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS breed TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS age INTEGER;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS size TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS energy_level TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS temperament TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS bio TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS photo_url TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS location TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS temperament_tags TEXT[] DEFAULT ARRAY[]::text[];
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS distance_km NUMERIC;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS instagram TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS tiktok TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS twitter TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS youtube TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS is_demo BOOLEAN DEFAULT false;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id);
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS date_of_birth DATE;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS sex TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS weight_kg NUMERIC;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS dog_friendly BOOLEAN;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS child_friendly BOOLEAN;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS vaccination_status TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS neutered_spayed BOOLEAN;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS additional_photo_urls TEXT[];
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS profile_visibility TEXT DEFAULT 'public' CHECK (profile_visibility IN ('public','hidden'));
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS country TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS city TEXT;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS approx_lat DOUBLE PRECISION;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS approx_lng DOUBLE PRECISION;
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'user' CHECK (source IN ('user','demo','seed'));
ALTER TABLE dog_profiles ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
