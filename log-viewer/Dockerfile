FROM node:20-alpine

WORKDIR /app

# node:20-alpine ya incluye wget, no necesita apk add adicional

COPY package.json ./
RUN npm install --production

COPY src/ ./src/

EXPOSE 3003

CMD ["node", "src/index.js"]
