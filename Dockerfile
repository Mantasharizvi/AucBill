# Stage 1: build the frontend into dist
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY index.html shared.js ./
COPY src ./src
COPY public ./public
RUN npx vite build

# Stage 2: run the server
FROM node:24-bookworm-slim
WORKDIR /opt/aucbill
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY api ./api
COPY --from=build /app/dist ./dist
COPY server.js shared.js ./
USER node
EXPOSE 5010
CMD ["node","server.js"]