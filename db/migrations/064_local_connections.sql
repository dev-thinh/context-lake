-- Only the single-user launcher has the key. Store an authenticated envelope, never plaintext.
CREATE TABLE lake.local_connections (
 tenant_id uuid NOT NULL,
 connection_id uuid NOT NULL,
 config_version bigint NOT NULL,
 envelope bytea NOT NULL,
 PRIMARY KEY (tenant_id,connection_id),
 FOREIGN KEY (tenant_id,connection_id) REFERENCES lake.connections ON DELETE CASCADE
);
SELECT lake.isolate('lake.local_connections');
GRANT SELECT,INSERT,UPDATE,DELETE ON lake.local_connections TO lake_control;
