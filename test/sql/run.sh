#!/usr/bin/env bash
# Rejoue le schéma complet sur un Postgres local, avec une imitation de Supabase, puis les tests.
# Usage : bash test/sql/run.sh   (variable PSQL pour changer la commande, par défaut « psql »)
set -euo pipefail
cd "$(dirname "$0")/../.."
PSQL=${PSQL:-psql}
DB=subsuelo_test_$$
$PSQL -q -c "create database $DB" postgres
trap '$PSQL -q -c "drop database if exists $DB" postgres' EXIT
$PSQL -v ON_ERROR_STOP=1 -q -d "$DB" \
  -f test/sql/00_supabase_simule.sql \
  -f supabase/migrations/0001_subsuelo.sql \
  -f supabase/migrations/0002_cascada.sql \
  -f supabase/migrations/0003_catalogo.sql
echo "Schéma appliqué sans erreur."
$PSQL -d "$DB" -f test/sql/10_triche.sql
