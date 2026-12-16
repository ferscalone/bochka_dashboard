FROM node:24-alpine
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --chown=node:node server.mjs index.html ./
USER node
EXPOSE 7000
CMD ["node", "server.mjs"]
