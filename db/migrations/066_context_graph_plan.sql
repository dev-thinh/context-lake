-- Large pinned graphs otherwise repeatedly scan materialized inventory per reference.
ALTER FUNCTION lake.context_graph SET enable_nestloop=off;
ALTER FUNCTION lake.context_graph SET jit=off;
