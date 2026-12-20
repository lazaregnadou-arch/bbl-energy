#!/bin/sh
# Copie quotidienne vers un second emplacement (disque, NAS, stockage cloud monté) :
#   - dump complet PostgreSQL (comptes, journal, photos compris) au format pg_dump ;
#   - fichiers de sauvegarde applicatifs (backend/data/backups/*.json.gz).
# Exemple crontab (utilisateur bbl) :  15 2 * * *  DATABASE_URL=postgres://bbl:MOTDEPASSE@localhost:5432/bbl /opt/bbl-energy/deploy/sauvegarde_externe.sh /mnt/sauvegardes/bbl
# Restauration d'un dump :  pg_restore --clean --if-exists -d "$DATABASE_URL" bbl-AAAAMMJJ.dump
set -e
DEST="${1:?destination manquante}"
: "${DATABASE_URL:?variable DATABASE_URL manquante}"
mkdir -p "$DEST"
pg_dump --format=custom --file="$DEST/bbl-$(date +%Y%m%d).dump" "$DATABASE_URL"
cp -n /opt/bbl-energy/backend/data/backups/*.json.gz "$DEST"/ 2>/dev/null || true
find "$DEST" \( -name '*.json.gz' -o -name '*.dump' \) -mtime +90 -delete
