FROM node:20-alpine

WORKDIR /app

# Instalar docker-cli y docker-compose para ejecutar comandos contra el socket montado
RUN apk add --no-cache docker-cli docker-compose

COPY package.json ./
RUN npm install --omit=dev

COPY src ./src

CMD ["node", "src/index.js"]
