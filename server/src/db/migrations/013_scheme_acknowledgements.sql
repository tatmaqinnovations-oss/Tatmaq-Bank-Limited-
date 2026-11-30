-- The Reserve Bank's retail payment guidelines (section 15) say the issuer of a payment instrument must publish clear terms and obtain the
-- acknowledgement of its users and its merchants before they take part: no one may be enrolled automatically. A card records the terms its
-- holder accepted when asking for it, and a merchant records theirs before taking a first payment. The version and a hash of the exact
-- text are kept, so it is always possible to show what a person agreed to.
ALTER TABLE cards ADD COLUMN terms_accepted_at TIMESTAMPTZ, ADD COLUMN terms_version TEXT, ADD COLUMN terms_hash TEXT;
ALTER TABLE customers ADD COLUMN merchant_terms_accepted_at TIMESTAMPTZ, ADD COLUMN merchant_terms_version TEXT, ADD COLUMN merchant_terms_hash TEXT;
