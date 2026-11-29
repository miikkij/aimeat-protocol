-- 0139_join_apps.sql
--
-- An app brings its signed-in person into an organism that named the app.
--
-- An app session could not join its person into any organism: POST /v1/organisms/:id/join asked
-- for the agent role, so a group app's own join button never worked and a new person without an
-- AI of their own could not get in. The organism now names the apps that may do it.
--
--   Organism.joinApps — NULL or a JSON array of "owner/filename": the apps that may join and remove
--                       their signed-in person. The person's half is the app grant holding
--                       organism:join. NULL reads as "no app", so every existing organism keeps
--                       its meaning.
--
-- No backfill.

ALTER TABLE "Organism" ADD COLUMN IF NOT EXISTS "joinApps" TEXT;
