-- Complaints. The Microfinance Act's code of conduct requires a way for customers to complain, and the Reserve Bank's Consumer Protection
-- Framework (No. 1-2017/BSD) says how it must work: acknowledge in writing within 48 hours, name the officer handling it, resolve within
-- 10 working days, keep the customer updated at least every 7 days if it takes longer, give the outcome in writing, and keep a record of
-- every complaint and response (at least two years; Tatmaq keeps them with the rest of its records).

CREATE TABLE complaints (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  channel TEXT NOT NULL DEFAULT 'APP' CHECK (channel IN ('APP', 'OFFICE', 'PHONE', 'EMAIL', 'OTHER')),
  category TEXT NOT NULL CHECK (category IN ('ACCOUNT', 'DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'LOAN', 'CARD', 'CHARGES', 'STAFF_CONDUCT', 'SECURITY', 'OTHER')),
  subject TEXT NOT NULL CHECK (char_length(subject) BETWEEN 3 AND 120),
  details TEXT NOT NULL CHECK (char_length(details) BETWEEN 10 AND 4000),
  related_reference TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'ESCALATED')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_on DATE NOT NULL,
  acknowledged_at TIMESTAMPTZ,
  due_on DATE NOT NULL,
  assigned_to BIGINT REFERENCES users (id),
  assigned_at TIMESTAMPTZ,
  last_update_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  outcome TEXT CHECK (outcome IN ('UPHELD', 'PARTLY_UPHELD', 'NOT_UPHELD', 'WITHDRAWN')),
  resolution TEXT,
  resolved_at TIMESTAMPTZ,
  resolved_by BIGINT REFERENCES users (id),
  escalated_to_rbz BOOLEAN NOT NULL DEFAULT FALSE,
  is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (status <> 'RESOLVED' OR (outcome IS NOT NULL AND resolution IS NOT NULL AND resolved_at IS NOT NULL))
);
CREATE INDEX complaints_customer_idx ON complaints (customer_id, id DESC);
CREATE INDEX complaints_open_idx ON complaints (status, due_on) WHERE status IN ('OPEN', 'IN_PROGRESS', 'ESCALATED');

-- Every response and step, with its date: the record the Framework asks for. Customers see the entries marked visible.
CREATE TABLE complaint_updates (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  complaint_id BIGINT NOT NULL REFERENCES complaints (id),
  kind TEXT NOT NULL CHECK (kind IN ('RECEIVED', 'ASSIGNED', 'UPDATE', 'RESOLVED', 'ESCALATED', 'NOTE')),
  message TEXT NOT NULL,
  visible_to_customer BOOLEAN NOT NULL DEFAULT TRUE,
  created_by BIGINT REFERENCES users (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX complaint_updates_idx ON complaint_updates (complaint_id, id);

-- A complaint record is never deleted or rewritten after it is resolved, only added to.
CREATE FUNCTION complaints_protect() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Complaint records cannot be deleted'; END IF;
  IF OLD.status = 'RESOLVED' AND (NEW.details IS DISTINCT FROM OLD.details OR NEW.subject IS DISTINCT FROM OLD.subject OR NEW.resolution IS DISTINCT FROM OLD.resolution OR NEW.outcome IS DISTINCT FROM OLD.outcome) THEN
    RAISE EXCEPTION 'A resolved complaint cannot be rewritten';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER complaints_protect_trg BEFORE UPDATE OR DELETE ON complaints FOR EACH ROW EXECUTE FUNCTION complaints_protect();

CREATE FUNCTION complaint_updates_protect() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Complaint responses cannot be changed or deleted';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER complaint_updates_protect_trg BEFORE UPDATE OR DELETE ON complaint_updates FOR EACH ROW EXECUTE FUNCTION complaint_updates_protect();
