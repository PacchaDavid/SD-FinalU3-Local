FROM node:20-alpine

WORKDIR /app

# node:20-alpine ya incluye wget, no necesita apk add adicional

# Copiar dependencias primero para cachear capas
COPY package.json ./
RUN npm install --production

# Copiar código fuente
COPY src/ ./src/

EXPOSE 3000

CMD ["node", "src/index.js"]
