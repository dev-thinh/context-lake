ALTER TABLE lake.invitations ADD COLUMN role_name text NOT NULL DEFAULT 'member' CHECK(role_name IN ('member','manager'));
ALTER TABLE lake.principals ADD COLUMN display_name text;
ALTER TABLE lake.connections ADD CONSTRAINT reference_only CHECK(secret_ref LIKE 'vault://_%');
