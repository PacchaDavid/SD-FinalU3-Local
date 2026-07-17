FROM node:20-alpine

WORKDIR /app

# node:20-alpine ya incluye wget para healthchecks

COPY package.json ./
RUN npm install --production

COPY src/ ./src/

EXPOSE 3004

CMD ["node", "src/index.js"]
