-- All timestamps are unix seconds (UTC). Phone numbers are E.164.
CREATE TABLE clients (
  id INTEGER PRIMARY KEY,
  business_name TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  owner_mobile TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  business_phone TEXT NOT NULL,
  twilio_number TEXT UNIQUE,
  timezone TEXT NOT NULL,
  service_area TEXT NOT NULL DEFAULT '',
  hours TEXT NOT NULL, -- JSON: {"mon":["08:00","17:00"],"sun":null,...}
  services TEXT NOT NULL DEFAULT '',
  emergency_policy TEXT NOT NULL DEFAULT '',
  ai_notes TEXT NOT NULL DEFAULT '',
  avg_job_value INTEGER NOT NULL DEFAULT 0, -- whole US dollars
  booking_mode TEXT NOT NULL DEFAULT 'request' CHECK (booking_mode IN ('request', 'calendar')),
  job_length_minutes INTEGER NOT NULL DEFAULT 120,
  google_tokens TEXT, -- encrypted with TOKEN_ENC_KEY
  ignore_numbers TEXT NOT NULL DEFAULT '[]', -- JSON array
  checklist TEXT NOT NULL DEFAULT '[]', -- JSON array of completed setup steps
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE calls (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  from_number TEXT NOT NULL,
  twilio_call_sid TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX calls_client ON calls(client_id, created_at);

CREATE TABLE conversations (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id),
  customer_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'handed_off', 'booked_request', 'booked', 'closed', 'opted_out')),
  issue TEXT,
  address TEXT,
  zip TEXT,
  name TEXT,
  urgency TEXT,
  preferred_window TEXT,
  ai_turns INTEGER NOT NULL DEFAULT 0,
  followup_stage INTEGER NOT NULL DEFAULT 0,
  next_followup_at INTEGER,
  last_inbound_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX conversations_customer ON conversations(client_id, customer_number, created_at);
CREATE INDEX conversations_followup ON conversations(next_followup_at) WHERE next_followup_at IS NOT NULL;

CREATE TABLE messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id),
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  body TEXT NOT NULL,
  twilio_sid TEXT UNIQUE,
  provider TEXT CHECK (provider IN ('gemini', 'groq', 'script', 'system')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX messages_conversation ON messages(conversation_id, id);

CREATE TABLE opt_outs (
  client_id INTEGER NOT NULL REFERENCES clients(id),
  number TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (client_id, number)
);

CREATE TABLE bookings (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id),
  start_at INTEGER,
  end_at INTEGER,
  google_event_id TEXT,
  confirmed_by_owner_at INTEGER
);
CREATE INDEX bookings_conversation ON bookings(conversation_id);

CREATE TABLE login_attempts (
  ip TEXT NOT NULL,
  at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX login_attempts_ip ON login_attempts(ip, at);
