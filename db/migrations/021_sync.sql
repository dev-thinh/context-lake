-- One stream per source. received and finished are durable high-water marks for signals only.
CREATE TABLE lake.streams (
 tenant_id uuid, source_id uuid, epoch bigint NOT NULL, connection_id uuid NOT NULL,
 config_version bigint NOT NULL, probe_hash text NOT NULL, fingerprint text NOT NULL,
 approved_by uuid NOT NULL, interval_ms integer NOT NULL, next_due bigint NOT NULL,
 reconcile_at bigint NOT NULL, received bigint NOT NULL DEFAULT 1, finished bigint NOT NULL DEFAULT 0,
 force_full boolean NOT NULL DEFAULT true, requested_id text,
 generation bigint NOT NULL DEFAULT 0, lease_until bigint, attempt integer NOT NULL DEFAULT 0,
 due bigint NOT NULL DEFAULT 0, stage text NOT NULL DEFAULT 'queued', fault text,
 last_claim bigint NOT NULL DEFAULT 0, PRIMARY KEY(tenant_id,source_id),
 FOREIGN KEY(tenant_id,source_id,epoch) REFERENCES lake.source_epochs,
 FOREIGN KEY(tenant_id,source_id,connection_id) REFERENCES lake.source_connections,
 FOREIGN KEY(tenant_id,approved_by) REFERENCES lake.principals,
 CHECK (finished<=received AND interval_ms>=60000)
);
CREATE TABLE lake.sync_parts (
 tenant_id uuid, source_id uuid, epoch bigint, partition text, fingerprint text NOT NULL,
 checkpoint jsonb, manifest jsonb NOT NULL DEFAULT '{}', success_ms bigint, progress integer DEFAULT 0,
 coverage text NOT NULL DEFAULT 'unknown' CHECK(coverage IN ('unknown','partial','complete')),
 PRIMARY KEY(tenant_id,source_id,epoch,partition),
 FOREIGN KEY(tenant_id,source_id,epoch) REFERENCES lake.source_epochs
);
CREATE TABLE lake.sync_events (
 tenant_id uuid, source_id uuid, event_id text, received_at bigint NOT NULL,
 PRIMARY KEY(tenant_id,source_id,event_id), FOREIGN KEY(tenant_id,source_id) REFERENCES lake.streams
);
CREATE TABLE lake.reservations (
 tenant_id uuid, source_id uuid, generation bigint, connection_id uuid NOT NULL,
 started bigint NOT NULL, deadline bigint NOT NULL, requests integer NOT NULL, bytes bigint NOT NULL,
 elapsed integer NOT NULL, settled boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,source_id,generation),
 FOREIGN KEY(tenant_id,source_id,connection_id) REFERENCES lake.source_connections,
 CHECK(requests>=0 AND bytes>=0 AND elapsed>=0)
);
CREATE INDEX quota_window ON lake.reservations(tenant_id,started,connection_id);
CREATE INDEX stream_due ON lake.streams(tenant_id,due,last_claim);
SELECT lake.isolate(('lake.'||t)::regclass) FROM unnest(ARRAY['streams','sync_parts','sync_events','reservations']) t;
GRANT SELECT,INSERT,UPDATE ON lake.streams,lake.sync_parts,lake.reservations TO lake_worker;
GRANT SELECT,INSERT ON lake.sync_events TO lake_worker;
GRANT SELECT,INSERT,UPDATE ON lake.streams TO lake_control;
GRANT INSERT ON lake.sync_parts TO lake_control;
GRANT SELECT(tenant_id,source_id,epoch,partition,success_ms,coverage,progress) ON lake.sync_parts TO lake_control;
GRANT UPDATE(settled),SELECT ON lake.reservations TO lake_control;
CREATE TABLE lake.refresh_limits (
 tenant_id uuid, actor_id uuid, bucket bigint, calls integer NOT NULL,
 PRIMARY KEY(tenant_id,actor_id,bucket), FOREIGN KEY(tenant_id,actor_id) REFERENCES lake.principals
);
SELECT lake.isolate('lake.refresh_limits');
GRANT SELECT,INSERT,UPDATE ON lake.refresh_limits TO lake_control;
