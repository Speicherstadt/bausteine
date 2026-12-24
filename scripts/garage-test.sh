#!/usr/bin/env bash
# Startet Garage, einen S3-kompatiblen Dienst, in Docker für die S3-Tests von gobd-kern und schreibt TEST_S3_URL auf die
# Standardausgabe (in der CI: >> "$GITHUB_ENV"). Ohne TEST_S3_URL überspringen sich diese Tests. Zwei Buckets: `test`
# und `test-leer`, der leer bleibt. Garage statt MinIO, weil MinIO keine Images mehr veröffentlicht (Speicherstadt/haben#765).
# GARAGE_NAME und GARAGE_PORT ändern Name des Containers und Port auf 127.0.0.1.
set -euo pipefail

name=${GARAGE_NAME:-bausteine-garage}
port=${GARAGE_PORT:-3900}
bild=dxflrs/garage:v2.6.0

konfig=$(mktemp)
trap 'rm -f "$konfig"' EXIT
# root_domain: Anfragen an <bucket>.localhost gehen an den Bucket, für den Test der Adressierung über den Host
cat >"$konfig" <<TOML
metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "[::]:3901"
rpc_public_addr = "127.0.0.1:3901"
rpc_secret = "$(openssl rand -hex 32)"

[s3_api]
s3_region = "garage"
api_bind_addr = "[::]:3900"
root_domain = ".localhost"
TOML

# Die Konfiguration per docker cp statt als Mount: So geht es auch, wo Docker in einer VM läuft, die /tmp nicht sieht
docker create --name "$name" -p "127.0.0.1:$port:3900" "$bild" >/dev/null
docker cp "$konfig" "$name:/etc/garage.toml"
docker start "$name" >/dev/null

# Ausgaben von Garage auf die Fehlerausgabe, damit auf der Standardausgabe nur TEST_S3_URL steht
garage() { docker exec "$name" /garage "$@" >&2; }
for _ in $(seq 30); do garage status 2>/dev/null && break; sleep 1; done
knoten=$(docker exec "$name" /garage node id -q 2>/dev/null | cut -d@ -f1)
garage layout assign -z test -c 1G "$knoten"
garage layout apply --version 1
schluessel=GK$(openssl rand -hex 12)
geheimnis=$(openssl rand -hex 32)
garage key import --yes -n test "$schluessel" "$geheimnis"
for bucket in test test-leer; do
  garage bucket create "$bucket"
  garage bucket allow --read --write --owner "$bucket" --key test
done

# 127.0.0.1 statt localhost: Docker veröffentlicht den Port nur über IPv4, localhost kann zuerst ::1 sein
echo "TEST_S3_URL=http://$schluessel:$geheimnis@127.0.0.1:$port/test?region=garage"
