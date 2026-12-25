# CourtHub web image: the Express gateway plus the built React app it serves.
# Build from the repository root (it needs both folders):
#   docker build -f bff/Dockerfile -t courthub-web .

FROM node:22-alpine AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=4000 \
    STATIC_DIR=/app/frontend/dist
WORKDIR /app/bff
COPY bff/package.json bff/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY bff/*.js ./
COPY --from=frontend /src/frontend/dist /app/frontend/dist
USER node
EXPOSE 4000
# Checks the whole path: gateway → backend → database. The host may choose another PORT.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server.js"]
