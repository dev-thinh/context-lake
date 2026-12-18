-- Existing rows have an unknown field set until the next publication or rebuild.
ALTER TABLE lake.graph_versions ADD COLUMN code_fields text[];
