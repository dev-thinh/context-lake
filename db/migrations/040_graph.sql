-- An assertion belongs to a resource version. Its lifetime and ACL follow that
-- version. Re-evaluate aliases in the reader's statement snapshot, never cache
-- an authorization result in a worker or materialize private paths.
ALTER TABLE lake.documents ADD COLUMN filename text;
UPDATE lake.documents d SET filename=u.filename FROM lake.uploads u
 WHERE (d.tenant_id,d.document_id,d.revision)=(u.tenant_id,u.document_id,u.base_revision+1)
 AND u.state='complete' AND NOT u.deleting;

CREATE TABLE lake.graph_versions (
 tenant_id uuid,source_id uuid,epoch bigint,resource_id uuid,version_id uuid,
 extractor text NOT NULL, script_allowed boolean NOT NULL, active boolean NOT NULL, locator text NOT NULL,
 PRIMARY KEY(tenant_id,source_id,epoch,resource_id,version_id),
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.resource_versions
);
CREATE UNIQUE INDEX graph_current ON lake.graph_versions(tenant_id,source_id,epoch,resource_id) WHERE active;
CREATE TABLE lake.graph_terms (
 tenant_id uuid,source_id uuid,epoch bigint,resource_id uuid,version_id uuid,
 term text, required text[] NOT NULL,
 PRIMARY KEY(tenant_id,source_id,epoch,resource_id,version_id,term),
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.graph_versions ON DELETE CASCADE
);
CREATE INDEX graph_lookup ON lake.graph_terms(tenant_id,term,source_id,epoch);
CREATE TABLE lake.graph_refs (
 tenant_id uuid,source_id uuid,epoch bigint,resource_id uuid,version_id uuid,
 proof text, required text[] NOT NULL, namespace text NOT NULL, term text NOT NULL,
 relation text NOT NULL, method text NOT NULL, locator text NOT NULL, reverse boolean NOT NULL,
 PRIMARY KEY(tenant_id,source_id,epoch,resource_id,version_id,proof),
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.graph_versions ON DELETE CASCADE
);
CREATE INDEX graph_reverse ON lake.graph_refs(tenant_id,namespace,term,source_id,epoch);
-- Explicit administrative approval. A source epoch change invalidates the mapping.
CREATE TABLE lake.graph_mappings (
 tenant_id uuid,source_id uuid,epoch bigint,target_source uuid,target_epoch bigint,
 approval text NOT NULL CHECK(length(approval)>0),
 PRIMARY KEY(tenant_id,source_id,epoch,target_source,target_epoch),
 FOREIGN KEY(tenant_id,source_id,epoch) REFERENCES lake.source_epochs,
 FOREIGN KEY(tenant_id,target_source,target_epoch) REFERENCES lake.source_epochs
);
SELECT lake.isolate(('lake.'||t)::regclass) FROM unnest(ARRAY['graph_versions','graph_terms','graph_refs','graph_mappings']) t;
GRANT SELECT,INSERT,DELETE ON lake.graph_versions,lake.graph_terms,lake.graph_refs TO lake_worker;
GRANT UPDATE(active) ON lake.graph_versions TO lake_worker;
GRANT SELECT ON lake.field_objects,lake.graph_mappings TO lake_worker;
GRANT SELECT ON lake.graph_versions,lake.graph_terms,lake.graph_refs,lake.graph_mappings,lake.source_epochs TO lake_reader;
CREATE INDEX graph_filename ON lake.documents(tenant_id,owner_id,filename) WHERE NOT deleted;

-- Resolve before filtering by field ACL. Two candidates (even one unreadable)
-- are enough to reject an alias. Never grant direct API access to this view.
CREATE VIEW lake.graph_resolution WITH (security_invoker=true) AS
 SELECT f.*, c.matches,c.dst,c.target_version,c.target_fields,c.target_source,
 CASE WHEN c.matches=0 THEN 'unresolved' WHEN c.matches=1 THEN 'resolved' ELSE 'ambiguous' END AS state
 FROM lake.graph_refs f JOIN lake.graph_versions g USING(tenant_id,source_id,epoch,resource_id,version_id)
 LEFT JOIN lake.documents owner_doc USING(tenant_id,source_id)
 CROSS JOIN LATERAL (
   SELECT count(*) matches,(array_agg(x.dst))[1] dst,(array_agg(x.ver))[1] target_version,
          (jsonb_agg(x.required)->0) target_fields,(array_agg(x.source_id))[1] target_source
   FROM (
     SELECT t.resource_id dst,t.version_id ver,t.required,t.source_id
     FROM lake.graph_terms t JOIN lake.graph_versions a USING(tenant_id,source_id,epoch,resource_id,version_id)
     WHERE t.tenant_id=f.tenant_id AND a.active AND t.term=f.term AND (
       (f.namespace='local' AND (t.source_id,t.epoch)=(f.source_id,f.epoch))
       OR (f.namespace IN ('mapped',t.source_id::text) AND EXISTS (
         SELECT FROM lake.graph_mappings m WHERE (m.tenant_id,m.source_id,m.epoch,m.target_source,m.target_epoch)
         =(f.tenant_id,f.source_id,f.epoch,t.source_id,t.epoch)))
     )
     UNION ALL
     SELECT d.document_id,NULL::uuid,'{}'::text[],d.source_id FROM lake.documents d
     WHERE f.namespace='file' AND d.tenant_id=f.tenant_id AND d.owner_id=owner_doc.owner_id
       AND NOT d.deleted AND d.revision>0 AND d.filename=f.term
     LIMIT 2
   ) x
 ) c
 WHERE g.active;
GRANT SELECT ON lake.graph_resolution TO lake_reader,lake_worker;
