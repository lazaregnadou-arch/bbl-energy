# Image conteneur (optionnelle). Construction depuis la racine du projet :
#   docker build -f deploy/Dockerfile -t bbl-energy .
#   docker run -it --rm --env-file backend/.env -v bbl-data:/app/backend/data bbl-energy node backend/src/server.js --init   (une seule fois)
#   docker run -d --name bbl -p 8080:8080 --env-file backend/.env -e TRUST_PROXY=1 -v bbl-data:/app/backend/data bbl-energy
# Le fichier backend/.env n'est JAMAIS copié dans l'image (.dockerignore) : il est passé au lancement (--env-file).
# Réglages publics de l'interface (frontend/.env, exclu de l'image) : --build-arg, ex. docker build --build-arg BBL_SYNC_SECONDS=30 …
# Le volume ne contient pas la base (elle est dans PostgreSQL) : seulement les sauvegardes fichiers et les identifiants initiaux.
FROM node:24-slim AS frontend
WORKDIR /app
COPY shared/ shared/
COPY frontend/ frontend/
ARG BBL_APP_TITLE BBL_API_URL BBL_SYNC_SECONDS BBL_RETRY_SECONDS BBL_GPS_TIMEOUT_SECONDS BBL_PAGE_SIZE
RUN node frontend/build.js

FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --omit=dev
COPY shared/ shared/
COPY backend/src/ backend/src/
COPY --from=frontend /app/frontend/dist/ frontend/dist/
ENV NODE_NO_WARNINGS=1 PORT=8080 HOST=0.0.0.0 DATA_DIR=/app/backend/data ENV_FILE=aucun
RUN mkdir -p /app/backend/data && chown node:node /app/backend/data
EXPOSE 8080
USER node
CMD ["node", "backend/src/server.js"]
