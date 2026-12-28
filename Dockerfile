FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src/ ./src/
RUN npm run build
RUN mkdir -p /home/node/data && chown node:node /home/node/data
USER node
CMD ["node","src/server.mjs"]
