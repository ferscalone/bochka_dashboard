FROM node:24-alpine
WORKDIR /app
COPY --chown=node:node server.mjs index.html ./
USER node
EXPOSE 7000
CMD ["node", "server.mjs"]
