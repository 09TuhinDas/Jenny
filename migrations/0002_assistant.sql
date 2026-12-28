ALTER TABLE conversations ADD COLUMN handled_message_id INTEGER NOT NULL DEFAULT 0; -- newest customer text already dealt with
ALTER TABLE conversations ADD COLUMN lead_alerted_at INTEGER;
ALTER TABLE conversations ADD COLUMN offered_slots TEXT; -- JSON array of start times offered from the calendar
CREATE INDEX conversations_inbound ON conversations(last_inbound_at);

ALTER TABLE messages ADD COLUMN error_code INTEGER; -- Twilio error when delivery failed
ALTER TABLE clients ADD COLUMN last_report_on TEXT; -- local date of the last weekly report

-- Unused until now, so it is safe to rebuild.
DROP TABLE bookings;
CREATE TABLE bookings (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  conversation_id INTEGER NOT NULL UNIQUE REFERENCES conversations(id),
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL,
  google_event_id TEXT,
  confirmed_by_owner_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
-- Two customers can't take the same calendar slot. The owner may still double-book on purpose.
CREATE UNIQUE INDEX bookings_slot ON bookings(client_id, start_at)
  WHERE google_event_id IS NOT NULL AND confirmed_by_owner_at IS NULL;

-- Outbox for owner alerts. Unsent ones are retried by the cron job.
CREATE TABLE alerts (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id),
  kind TEXT NOT NULL,
  sms TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  sms_sid TEXT,
  email_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX alerts_conversation ON alerts(conversation_id);
CREATE INDEX alerts_created ON alerts(created_at);
CREATE INDEX alerts_sms_sid ON alerts(sms_sid);
