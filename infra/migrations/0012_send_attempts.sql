-- attempted_at: brevet kan ha lämnat servern. Sätts precis före leverans och tas
-- bort bara när det är säkert att inget levererades.
ALTER TABLE send_job_recipients ADD COLUMN attempted_at INTEGER;
-- Antal som kan ha nåtts, sparat när ett utskick tas bort och raderna försvinner.
ALTER TABLE send_jobs ADD COLUMN reached_count INTEGER NOT NULL DEFAULT 0;
-- Loggen söks per mottagare när det avgörs om brevet redan har gått iväg.
CREATE INDEX idx_send_log_job_recipient
  ON send_log(send_job_id, recipient_email COLLATE NOCASE, status);
-- Avbrutna rader vars brev enligt loggen gick iväg, men vars uppdatering uteblev.
UPDATE send_job_recipients SET status = 'ok', error = NULL
 WHERE status = 'cancelled' AND EXISTS (SELECT 1 FROM send_log l
   WHERE l.send_job_id = send_job_recipients.send_job_id AND l.status = 'ok'
     AND l.recipient_email = send_job_recipients.recipient_email COLLATE NOCASE);
UPDATE send_jobs SET sent_count = (SELECT COUNT(*) FROM send_job_recipients r
   WHERE r.send_job_id = send_jobs.id AND r.status = 'ok')
 WHERE status = 'cancelled'
   AND EXISTS (SELECT 1 FROM send_job_recipients r WHERE r.send_job_id = send_jobs.id);
