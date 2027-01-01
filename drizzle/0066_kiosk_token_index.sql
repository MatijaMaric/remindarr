-- Migration 0031 bundled its second statement without a breakpoint, so
-- prepared-statement migrators only executed the ADD COLUMN.
CREATE UNIQUE INDEX IF NOT EXISTS users_kiosk_token_idx ON users(kiosk_token);
