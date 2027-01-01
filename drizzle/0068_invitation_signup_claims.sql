ALTER TABLE invitations ADD COLUMN signup_claim_token TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE invitations ADD COLUMN signup_claim_expires_at TEXT NOT NULL DEFAULT '';
