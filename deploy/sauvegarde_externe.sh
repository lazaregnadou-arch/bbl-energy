#!/bin/sh
# Copie quotidienne des sauvegardes vers un second emplacement (disque, NAS, stockage cloud monté).
# Exemple crontab :  15 2 * * *  /opt/bbl-energy/deploy/sauvegarde_externe.sh /mnt/sauvegardes/bbl
DEST="${1:?destination manquante}"
mkdir -p "$DEST" && cp -n /opt/bbl-energy/data/backups/*.json.gz "$DEST"/ && find "$DEST" -name '*.json.gz' -mtime +90 -delete
