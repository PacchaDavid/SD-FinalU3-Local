FROM node:20-alpine

WORKDIR /app

# node:20-alpine ya incluye wget (para healthchecks) y bash (para /dev/tcp)
# El monitoreo TCP se hace vía módulo net de Node.js

COPY package.json ./
RUN npm install --production

COPY src/ ./src/

EXPOSE 3002

CMD ["node", "src/index.js"]
