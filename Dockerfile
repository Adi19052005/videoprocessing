FROM node:20-alpine

# Install ffmpeg (REQUIRED for your project)
RUN apk add --no-cache ffmpeg

WORKDIR /usr/src/app

COPY package.json package-lock.json ./
RUN npm install

COPY . .

CMD ["node", "worker.js"]
