FROM node:24-alpine AS checked
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY server/ ./server/
COPY public/ ./public/
COPY tests/ ./tests/
RUN node --test tests/*.test.mjs

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=7000 BOCHKA_CONTAINER=1
COPY --from=checked /app/node_modules/ws/ ./node_modules/ws/
COPY --from=checked /app/server/ ./server/
COPY --from=checked /app/public/ ./public/
USER node
EXPOSE 7000
CMD ["node", "server/gateway.mjs"]
