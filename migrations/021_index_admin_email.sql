-- Migration: Add unique index on email column in tbl_admins for faster login lookups
-- Description: Ensures that email lookups during login are as fast as possible.

CREATE UNIQUE INDEX idx_admins_email ON tbl_admins(email);
