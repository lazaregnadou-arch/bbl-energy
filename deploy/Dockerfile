# Image conteneur (optionnelle). Construction depuis la racine du projet :
#   docker build -f deploy/Dockerfile -t bbl-energy .
#   docker run -it --rm -v bbl-data:/app/data bbl-energy node server/server.js --init     (une seule fois)
#   docker run -d --name bbl -p 8080:8080 -e TRUST_PROXY=1 -v bbl-data:/app/data bbl-energy
FROM node:24-slim
WORKDIR /app
COPY . .
ENV NODE_NO_WARNINGS=1 PORT=8080 HOST=0.0.0.0 DATA_DIR=/app/data
RUN node build.js
EXPOSE 8080
CMD ["node", "server/server.js"]
