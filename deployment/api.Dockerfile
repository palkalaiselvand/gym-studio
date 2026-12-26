FROM node:22-alpine AS build
WORKDIR /app
COPY api/package.json api/package-lock.json ./api/
RUN npm ci --prefix api
COPY api/ ./api/
# The types the API and the UI share (types only: nothing of it reaches the runtime image).
COPY contract/ ./contract/
COPY database/seeds/ ./database/seeds/
RUN npm run build --prefix api

FROM node:22-alpine AS runtime
ENV NODE_ENV=production PORT=5000
ARG APP_UID=1000
ARG APP_GID=1000
WORKDIR /app
COPY api/package.json api/package-lock.json ./api/
RUN npm ci --omit=dev --prefix api && npm cache clean --force
COPY --from=build /app/api/dist ./api/dist
COPY --from=build /app/database/seeds ./database/seeds
WORKDIR /app/api
USER ${APP_UID}:${APP_GID}
EXPOSE 5000
# One image, three commands (docs/deployment.md): the API (default), `node dist/worker.js` for the scheduled jobs,
# and `node dist/migrate.js` for the migration release step.
CMD ["node", "dist/server.js"]
