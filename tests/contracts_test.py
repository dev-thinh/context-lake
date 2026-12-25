"""Structural, JSON Schema and wire example checks. No HTTP requests."""
from pathlib import Path
import copy
import json
import re
from jsonschema import Draft202012Validator as Validator, FormatChecker

docs = Path(__file__).resolve().parents[1] / "docs"
read = lambda p: (docs / p).read_text(encoding="utf8")
api = json.loads(read("contracts/openapi.json"))
mcp = json.loads(read("contracts/mcp-tools.json"))
jobs = json.loads(read("contracts/jobs.schema.json"))
schemas = api["components"]["schemas"]

def deref(value):
    if isinstance(value, list):
        return [deref(v) for v in value]
    if not isinstance(value, dict):
        return value
    if "$ref" in value:
        target = api
        assert value["$ref"].startswith("#/")
        for k in value["$ref"][2:].split("/"):
            target = target[k]
        return deref(target)
    return {k:deref(v) for k,v in value.items()}

def check(schema, data, valid=True):
    if isinstance(schema,str):
        schema = deref(schemas[schema])
    errors = list(Validator(schema, format_checker=FormatChecker()).iter_errors(data))
    assert (not errors) == valid, (errors[0].message if errors else "expected rejection", data)

def examples(file):
    return [json.loads(x) for x in re.findall(r"```json\s*(.*?)```",read(file),re.S)]

assert api["openapi"] == "3.1.1" and api["servers"] == [{"url":"/v1"}]
deref(api)
for schema in schemas.values():
    Validator.check_schema(schema)
Validator.check_schema(jobs)
ids = set()
for path, methods in api["paths"].items():
    for method, operation in methods.items():
        name = operation["operationId"]
        assert name not in ids, name
        ids.add(name)
        params = operation.get("parameters",[])
        assert set(re.findall(r"{(\w+)}",path)) == {p["name"] for p in params if p["in"]=="path" and p["required"]}, path
        headers = {p["name"] for p in params if p["in"]=="header" and p["required"]}
        if method in ("patch","delete","put"):
            assert {"If-Match","Idempotency-Key"} <= headers, name
        assert "default" in operation["responses"]
        if "requestBody" in operation:
            for media in operation["requestBody"]["content"].values():
                Validator.check_schema(deref(media["schema"]))
        for response in operation["responses"].values():
            for media in deref(response).get("content",{}).values():
                Validator.check_schema(media["schema"])
assert len(ids)==98 and {"changeGraphMapping","listGraphMappings","answerLocal","personalPdiOrigin","verifyPersonalPdi","tableRules","buildEvidence","analyzeGraph"} <= ids
tools = {t["name"]:t for t in mcp["tools"]}
endpoint = api["paths"]["/evidence"]["post"]
assert tools["lake_evidence"]["inputSchema"] == deref(endpoint["requestBody"]["content"]["application/json"]["schema"])
assert tools["lake_evidence"]["outputSchema"] == deref(endpoint["responses"]["200"]["content"]["application/json"]["schema"])
for name, req, res in [("lake_overview","Overview","OverviewResult"),("lake_search","Search","Results"),("lake_inspect","Inspect","GraphResult"),("lake_impact","Impact","GraphResult")]:
    t=tools[name]
    assert t["annotations"]["readOnlyHint"] and not t["annotations"]["destructiveHint"]
    Validator.check_schema(t["inputSchema"])
    Validator.check_schema(t["outputSchema"])
    if name != "lake_overview":
        assert t["inputSchema"] == deref(schemas[req]), name
    assert t["outputSchema"] == deref(schemas[res]), name

for file, names in {
    "contracts/api.md":["Resolve","Snapshot","Expand","GraphResult","Error"],
    "contracts/connectors/management.md":["ConnectionInput","Connection","Connection","DiscoveryAccepted","Discovery","CreateSource","SourceAccepted"],
    "engineering/ingestion.md":["Event"]
}.items():
    cases=examples(file)
    assert len(cases)==len(names),file
    for name, data in zip(names,cases):
        check(name,data)

resolve={"sources":[],"include_personal":True,"freshness":{"mode":"cached"}}
check("Resolve",resolve)
check("Snapshot",{"snapshot_id":"s","expires_at":"2026-12-18T12:00:00Z","sources":[],"warnings":[]})
check(tools["lake_overview"]["inputSchema"],{"context":resolve})
check(tools["lake_overview"]["inputSchema"],{"context":resolve,"snapshot_id":"s"},False)
check("Resolve",{**resolve,"tenant_id":"t2"},False)
check("Resolve",{**resolve,"freshness":{"mode":"bounded"}},False)
check("Resolve",{**resolve,"sources":[{"source_id":"s","mode":"pin"}]},False)
check("Expand",{"snapshot_id":"s","root_ids":["r"],"depth":4},False)
check("Path",{"snapshot_id":"s","from_id":"r","to_id":"t","max_hops":7},False)
check("ConnectionInput",{**examples("contracts/connectors/management.md")[0],"client_secret":"unsafe"},False)
check("CreateSource",{"connection_id":"test"},False)
check("CreateSource",{**examples("contracts/connectors/management.md")[5],"selection":[]},False)
check("Search",{"snapshot_id":"s","mode":"ranked"},False)
check("Search",{"snapshot_id":"s","mode":"list"})
check("Event",{**examples("engineering/ingestion.md")[0],"source_id":"forged"},False)
check("Event",{**examples("engineering/ingestion.md")[0],"action":"upsert"},False)
check("Refresh",{"reason":"verify","resource_ids":["r1"],"partitions":["table"]},False)
check("Refresh",{"reason":"verify","resource_ids":["r1","r1"]},False)
check("Refresh",{"reason":"verify","resource_ids":["r1"]})
v=examples("contracts/connectors/sdk.md")[0]
check(jobs,v)
base=copy.deepcopy(v["payload"])
del base["mode"]
for kind, payload in {
    "sync":v["payload"],
    "discover":{"connection_id":"c1","discovery_id":"d1","config_version":"1"},
    "refresh":{**base,"resource_ids":["r1"]},
    "ingest_document":{"source_id":"s","epoch":"1","document_id":"d","upload_id":"u","expected_version":None},
    "enrich":{"source_id":"s","epoch":"1","published_revision":"2","manifest_id":"m","profile_id":"p"}
}.items():
    check(jobs,{**v,"job_kind":kind,"payload":payload})
    check(jobs,{**v,"job_kind":kind,"payload":{**payload,"credential":"unsafe"}},False)
print(f"PASS {len(ids)} HTTP operations, {len(schemas)} component schemas, {len(tools)} MCP tools, 5 job types, examples and negative cases")

# Verify the example against HTTP contracts, without calling a provider.
steps = json.loads((docs.parent/"tests/fixtures/connection-flow.json").read_text(encoding="utf8"))
index = {op["operationId"]:op for methods in api["paths"].values() for op in methods.values()}
for step in steps:
    op = index[step["operationId"]]
    if "requestBody" in op:
        check(deref(op["requestBody"]["content"]["application/json"]["schema"]),step["request"])
    status = str(step["status"])
    if status.startswith("2"):
        response = op["responses"][status]
    else:
        response = deref(op["responses"]["default"])
    check(deref(response["content"]["application/json"]["schema"]),step["response"])
assert not steps[0]["response"]["sources"] and not steps[5]["response"]["sources"]
assert steps[4]["response"]["discovery_id"] == steps[6]["request"]["discovery_id"]
assert steps[6]["request"]["embedding_policy"]["mode"] == "off"
for pub, snap, graph in [(7,8,9),(11,12,13)]:
    response = steps[snap]["response"]
    assert steps[pub]["response"]["published_revision"] == response["sources"][0]["published_revision"]
    assert steps[graph]["request"]["snapshot_id"] == response["snapshot_id"]
    assert steps[graph]["response"]["snapshot_id"] == response["snapshot_id"]
    versions = {n["id"]:n["version"] for n in steps[graph]["response"]["nodes"]}
    for edge in steps[graph]["response"]["edges"]:
        assert edge["from_id"] in versions and edge["to_id"] in versions
        for ev in edge["evidence"]:
            assert versions[ev["resource_id"]] == ev["version"]
assert steps[9]["response"]["nodes"][1]["excerpt"] != steps[13]["response"]["nodes"][1]["excerpt"]
assert steps[9]["response"]["nodes"][2] == steps[13]["response"]["nodes"][2]
assert steps[14]["response"]["error"]["code"] == "SNAPSHOT_INVALIDATED"
print(f"PASS {len(steps)} simulated wire exchanges, publication, evidence and revocation invariants")
