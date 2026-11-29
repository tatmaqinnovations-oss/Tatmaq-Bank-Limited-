-- 004_cards_docs_notifications.sql
-- Card management (issuer-held secrets only), documents and signatures, notifications and the simulated message outbox.

CREATE TABLE cards (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  customer_id BIGINT NOT NULL REFERENCES customers (id),
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  card_type TEXT NOT NULL CHECK (card_type IN ('PHYSICAL', 'VIRTUAL')),
  status TEXT NOT NULL DEFAULT 'REQUESTED'
    CHECK (status IN ('REQUESTED', 'ISSUED', 'ACTIVE', 'FROZEN', 'LOST', 'CLOSED', 'REJECTED')),
  network_label TEXT NOT NULL DEFAULT 'SIMULATED',
  issuer_token TEXT,
  last4 TEXT,
  expiry_month INT,
  expiry_year INT,
  holder_name TEXT NOT NULL,
  limits JSONB NOT NULL DEFAULT '{}',
  replaces_card_id BIGINT REFERENCES cards (id),
  fee_amount BIGINT NOT NULL DEFAULT 0,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  issued_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  frozen_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  decided_by BIGINT REFERENCES users (id),
  rejection_reason TEXT,
  is_simulated BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE INDEX cards_customer_idx ON cards (customer_id);

CREATE TABLE card_transactions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id BIGINT NOT NULL REFERENCES cards (id),
  account_id BIGINT NOT NULL REFERENCES accounts (id),
  kind TEXT NOT NULL CHECK (kind IN ('PURCHASE', 'ATM', 'ONLINE')),
  amount BIGINT NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL,
  merchant TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('APPROVED', 'DECLINED')),
  decline_reason TEXT,
  journal_entry_id BIGINT REFERENCES journal_entries (id),
  is_simulated BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX card_transactions_card_idx ON card_transactions (card_id, created_at DESC);

CREATE TABLE documents (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  customer_id BIGINT REFERENCES customers (id),
  related_type TEXT,
  related_id BIGINT,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INT NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  iv TEXT NOT NULL,
  auth_tag TEXT NOT NULL,
  uploaded_by BIGINT REFERENCES users (id),
  retention_until DATE,
  is_simulated BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX documents_customer_idx ON documents (customer_id);
CREATE INDEX documents_related_idx ON documents (related_type, related_id);

CREATE TABLE signatures (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id BIGINT REFERENCES documents (id),
  subject_type TEXT NOT NULL,
  subject_id BIGINT NOT NULL,
  signer_user_id BIGINT NOT NULL REFERENCES users (id),
  method TEXT NOT NULL,
  typed_name TEXT,
  doc_sha256 TEXT,
  ip TEXT,
  user_agent TEXT,
  signed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users (id),
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}',
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

CREATE TABLE outbox_messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT REFERENCES users (id),
  channel TEXT NOT NULL CHECK (channel IN ('SMS', 'EMAIL')),
  to_address TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'NOTICE',
  status TEXT NOT NULL DEFAULT 'SIMULATED' CHECK (status IN ('SIMULATED', 'SENT', 'FAILED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX outbox_user_idx ON outbox_messages (user_id, created_at DESC);
