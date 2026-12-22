FROM node:24-bookworm-slim
WORKDIR /opt/aucbill
COPY package*.json setup.js ./
RUN npm ci --omit=dev --ignore-scripts
COPY api ./api
COPY dist ./dist
COPY server.js shared.js ./
USER node
EXPOSE 5010
CMD ["node","server.js"]

