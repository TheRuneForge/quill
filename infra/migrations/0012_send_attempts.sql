-- attempted_at: brevet kan ha lämnat servern. Sätts precis före leverans och tas
-- bort bara när det är säkert att inget levererades.
ALTER TABLE send_job_recipients ADD COLUMN attempted_at INTEGER;
-- Antal som kan ha nåtts, sparat när ett utskick tas bort och raderna försvinner.
ALTER TABLE send_jobs ADD COLUMN reached_count INTEGER NOT NULL DEFAULT 0;
