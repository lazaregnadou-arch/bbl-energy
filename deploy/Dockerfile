# Image conteneur (optionnelle). Construction depuis la racine du projet :
#   docker build -f deploy/Dockerfile -t bbl-energy .
#   docker run -it --rm -e DATABASE_URL=postgres://bbl:MOTDEPASSE@hote-postgres:5432/bbl -v bbl-data:/app/data bbl-energy node server/server.js --init   (une seule fois)
#   docker run -d --name bbl -p 8080:8080 -e TRUST_PROXY=1 -e DATABASE_URL=postgres://bbl:MOTDEPASSE@hote-postgres:5432/bbl -v bbl-data:/app/data bbl-energy
# Le volume /app/data ne contient plus la base (elle est dans PostgreSQL) : seulement les sauvegardes fichiers et les identifiants initiaux.
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_NO_WARNINGS=1 PORT=8080 HOST=0.0.0.0 DATA_DIR=/app/data
RUN node build.js && mkdir -p /app/data && chown node:node /app/data
EXPOSE 8080
USER node
CMD ["node", "server/server.js"]
