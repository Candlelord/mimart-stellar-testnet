FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.mjs cctp.mjs bridge.js receiving-account.mjs pricing.mjs passkey.mjs passkey-client.mjs ./
RUN npm run build
RUN mkdir -p /home/node/data && chown node:node /home/node/data
USER node
CMD ["node","server.mjs"]
