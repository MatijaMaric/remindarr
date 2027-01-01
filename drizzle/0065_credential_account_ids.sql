-- Better Auth looks up local credentials by the owner's stable user ID.
-- Previous local installs used usernames. Abort on ambiguous mappings instead
-- of picking a password or moving a credential from one user to another.
CREATE TEMP TABLE credential_identity_check (
  owner TEXT NOT NULL UNIQUE,
  identity TEXT NOT NULL UNIQUE,
  valid INTEGER NOT NULL CHECK (valid = 1)
);
--> statement-breakpoint
INSERT INTO credential_identity_check (owner, identity, valid)
SELECT a.user_id, a.account_id,
       a.account_id = a.user_id OR (
         a.account_id = u.username AND NOT EXISTS (
           SELECT 1 FROM users other WHERE other.id = a.account_id
         )
       )
FROM account a LEFT JOIN users u ON u.id = a.user_id
WHERE a.provider_id = 'credential';
--> statement-breakpoint
DROP TABLE temp.credential_identity_check;
--> statement-breakpoint
UPDATE account SET account_id = user_id
WHERE provider_id = 'credential' AND account_id <> user_id;
