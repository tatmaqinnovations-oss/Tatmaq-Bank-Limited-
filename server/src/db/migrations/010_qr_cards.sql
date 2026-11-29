-- 010_qr_cards.sql
-- Tatmaq QR cards: Tatmaq's own closed-loop cards. A card is identified by a public code (printed on the card and held in its QR) and the
-- customer's PIN authorises each payment. Merchants are customers whom staff have allowed to accept card payments.

ALTER TABLE cards
  ADD COLUMN public_code TEXT,
  ADD COLUMN printed_at TIMESTAMPTZ,
  ADD COLUMN printed_by BIGINT REFERENCES users (id),
  ADD COLUMN print_count INT NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX cards_public_code_idx ON cards (public_code) WHERE public_code IS NOT NULL;

ALTER TABLE customers
  ADD COLUMN merchant_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN merchant_enabled_at TIMESTAMPTZ,
  ADD COLUMN merchant_enabled_by BIGINT REFERENCES users (id);

-- A QR card payment is a transfer from the cardholder to the merchant, so it counts toward the same limits and appears in the same places.
ALTER TABLE transfers
  ADD COLUMN channel TEXT NOT NULL DEFAULT 'APP' CHECK (channel IN ('APP', 'QR_CARD')),
  ADD COLUMN card_id BIGINT REFERENCES cards (id);

ALTER TABLE card_transactions
  ADD COLUMN acceptor_customer_id BIGINT REFERENCES customers (id),
  ADD COLUMN transfer_id BIGINT REFERENCES transfers (id);
