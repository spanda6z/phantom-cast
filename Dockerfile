FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
RUN mkdir -p storage/uploads assets && ffmpeg -hide_banner -loglevel error -f lavfi -i "color=c=0x17132b:s=1280x720:r=30:d=8" -f lavfi -i "sine=frequency=220:duration=8" -shortest -c:v libx264 -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart -y assets/default_hype.mp4 && ffmpeg -hide_banner -loglevel error -f lavfi -i "color=c=0x17132b:s=1280x720" -vf "drawtext=text=PHANTOMCAST:fontcolor=white:fontsize=72:x=(w-text_w)/2:y=(h-text_h)/2" -frames:v 1 -y assets/welcome_banner.png
RUN for f in src/*.js src/bot/*.js src/database/*.js src/services/*.js; do node --check "$f"; done
ENV NODE_ENV=production
CMD ["npm","start"]