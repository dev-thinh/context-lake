-- Precompute only searchable metadata, never code or passage bodies. Use
-- a separate tenant-protected table to avoid rewriting resource_versions.
CREATE TABLE lake.label_index (
 tenant_id uuid,source_id uuid,epoch bigint,resource_id uuid,version_id uuid,
 label text NOT NULL, PRIMARY KEY(tenant_id,source_id,epoch,resource_id,version_id),
 FOREIGN KEY(tenant_id,source_id,epoch,resource_id,version_id) REFERENCES lake.resource_versions ON DELETE CASCADE
);
CREATE FUNCTION lake.label_terms(a jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT lower(concat_ws(chr(1),left(a->>'name',256),left(a->>'element',256),left(a->>'short_description',256),
   left(a->>'field',256),left(a->>'heading',256),left(a->>'label',256),left(a->>'title',256),
   left(concat_ws('.',a->>'name',a->>'element'),256)))
$$;
SET LOCAL row_security=off;
INSERT INTO lake.label_index
 SELECT tenant_id,source_id,epoch,resource_id,version_id,lake.label_terms(attributes)
 FROM lake.resource_versions WHERE state='live';
SET LOCAL row_security=on;
SELECT lake.isolate('lake.label_index');
GRANT SELECT,INSERT ON lake.label_index TO lake_reader;
CREATE FUNCTION lake.index_labels() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO lake.label_index
 SELECT tenant_id,source_id,epoch,resource_id,version_id,lake.label_terms(attributes)
 FROM added WHERE state='live';
 RETURN NULL;
END $$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.index_labels OWNER TO lake_reader;
ALTER FUNCTION lake.label_terms OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.index_labels,lake.label_terms FROM PUBLIC;
CREATE TRIGGER index_labels AFTER INSERT ON lake.resource_versions REFERENCING NEW TABLE AS added
 FOR EACH STATEMENT EXECUTE FUNCTION lake.index_labels();
-- Labels may come from a secondary field when the primary name is hidden.
-- Search all label inputs first and verify the projected label in the caller.
CREATE FUNCTION lake.search_items(ws uuid,pins jsonb,ranked text[],phrase text)
RETURNS TABLE(item jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
DECLARE
 candidates text[];
BEGIN
 IF phrase IS NULL THEN
   candidates := ranked;
 ELSE
   SELECT ARRAY(
    SELECT resource_id::text FROM lake.label_index v
    JOIN jsonb_to_recordset(pins) p(source_id uuid,epoch bigint) USING(source_id,epoch)
    WHERE strpos(v.label,lower(phrase))>0 LIMIT 2049
   ) INTO candidates;
   candidates := candidates || ranked || ARRAY[phrase] || ARRAY(
     SELECT document_id::text FROM lake.documents d
     JOIN jsonb_to_recordset(pins) p(source_id uuid) USING(source_id)
   );
 END IF;
 IF cardinality(candidates)>2048 THEN
   RETURN QUERY SELECT * FROM lake.context_items(ws,pins);
 ELSE
   RETURN QUERY SELECT * FROM lake.context_lookup(ws,pins,candidates);
 END IF;
END $$;

-- Seek in UUID index order, checking ACLs in bounded batches. Private file
-- roots and their sections share the existing virtual-document ordering.
CREATE FUNCTION lake.list_items(ws uuid,pins jsonb,kinds text[],after_id text,take integer)
RETURNS TABLE(item jsonb) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog SET jit=off AS $$
DECLARE
 cursor_id uuid;
 batch text[];
 n integer;
 remaining integer := take;
BEGIN
 IF take IS NULL OR take NOT BETWEEN 1 AND 101 THEN RAISE EXCEPTION 'invalid page size'; END IF;
 IF EXISTS(SELECT FROM lake.documents d JOIN jsonb_to_recordset(pins) p(source_id uuid) USING(source_id)) THEN
    RETURN QUERY SELECT v.item FROM lake.context_items(ws,pins) v
      WHERE (kinds IS NULL OR v.item->>'kind'=ANY(kinds))
      AND (after_id IS NULL OR (v.item->>'id') COLLATE "C" > after_id)
      ORDER BY (v.item->>'id') COLLATE "C" LIMIT take;
    RETURN;
 END IF;
 cursor_id := after_id::uuid;
 LOOP
   SELECT ARRAY(SELECT r.resource_id::text FROM lake.resources r
     WHERE r.retired_at IS NULL AND (cursor_id IS NULL OR r.resource_id>cursor_id)
       AND (kinds IS NULL OR r.kind=ANY(kinds))
       AND (r.source_id,r.epoch) IN (SELECT source_id,epoch FROM jsonb_to_recordset(pins) p(source_id uuid,epoch bigint))
     ORDER BY r.resource_id LIMIT 128) INTO batch;
   EXIT WHEN cardinality(batch)=0;
   RETURN QUERY SELECT v.item FROM lake.context_lookup(ws,pins,batch) v
      WHERE kinds IS NULL OR v.item->>'kind'=ANY(kinds)
      ORDER BY (v.item->>'id') COLLATE "C" LIMIT remaining;
   GET DIAGNOSTICS n = ROW_COUNT;
   remaining := remaining - n;
   EXIT WHEN remaining=0 OR cardinality(batch)<128;
   cursor_id := batch[128]::uuid;
 END LOOP;
END $$;
GRANT CREATE ON SCHEMA lake TO lake_reader;
ALTER FUNCTION lake.lexical_ids OWNER TO lake_reader;
ALTER FUNCTION lake.search_items OWNER TO lake_reader;
ALTER FUNCTION lake.list_items OWNER TO lake_reader;
REVOKE CREATE ON SCHEMA lake FROM lake_reader;
REVOKE ALL ON FUNCTION lake.lexical_ids,lake.search_items,lake.list_items FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lake.search_items,lake.list_items TO lake_control;
