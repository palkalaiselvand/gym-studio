#!/bin/sh
# Creates the runtime login role on the reference database's first start (docs/deployment.md, "Database roles").
# It may sign in and become gym_studio_app, the role the migrations grant each table to; it owns nothing, cannot
# create tables, and cannot bypass row-level security. The first migration creates gym_studio_app.
set -eu
psql --variable ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set runtime_password="$RUNTIME_DB_PASSWORD" <<'SQL'
CREATE ROLE gym_studio_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE ROLE gym_runtime LOGIN PASSWORD :'runtime_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS IN ROLE gym_studio_app;
CREATE SCHEMA gym AUTHORIZATION gym_owner;
GRANT USAGE ON SCHEMA gym TO gym_studio_app;
GRANT gym_studio_app TO gym_owner;
SQL
