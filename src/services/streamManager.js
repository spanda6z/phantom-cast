const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { InlineKeyboard } = require('grammy');
const config = require('../config');
const db = require('../database/db');

const UPLOADS_DIR = path.resolve(__dirname, '../../storage/uploads');
const DEFAULT_VIDEO = path.resolve(config.DEFAULT_VIDEO_PATH);
const runningWorkers = new Map();

class StreamManager {
  constructor(bot) {
    this.bot = bot;
  }

  cleanupUpload(mediaPath) {
    if (!mediaPath) return;
    const resolved = path.resolve(mediaPath);
    if (resolved === DEFAULT_VIDEO) return;
    if (resolved.startsWith(UPLOADS_DIR) && fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  }

  startStream(streamId) {
    const stream = db.getStreamById(streamId);
    if (!stream) return;
    this.killProcessOnly(streamId);

    const nowSec = Math.floor(Date.now() / 1000);
    const durationToRun = stream.status === 'live' && stream.end_time
      ? stream.end_time - nowSec
      : stream.remaining_sec;

    if (durationToRun <= 0) {
      db.endStream(streamId, 'ended');
      this.cleanupUpload(stream.media_path);
      return;
    }
    if (stream.status !== 'live' || !stream.end_time) db.setStreamLive(streamId, durationToRun);

    const endpoint = `${stream.rtmps_url.replace(/\/$/, '')}/${stream.streamKey}`;
    const spawnTimestamp = Date.now();
    const proc = spawn('ffmpeg', [
      '-re', '-stream_loop', '-1', '-t', String(durationToRun),
      '-i', stream.media_path, '-c:v', 'copy', '-c:a', 'copy', '-f', 'flv', endpoint,
    ]);
    runningWorkers.set(streamId, { process: proc, startedAt: spawnTimestamp });

    proc.on('close', (code) => {
      const worker = runningWorkers.get(streamId);
      runningWorkers.delete(streamId);
      if (worker?.manualStop) return;

      const latest = db.getStreamById(streamId);
      if (!latest || latest.status !== 'live') return;
      const timeLeft = latest.end_time - Math.floor(Date.now() / 1000);
      if (timeLeft <= 2) {
        db.endStream(streamId, 'ended');
        this.cleanupUpload(latest.media_path);
        this.bot.api.sendMessage(
          latest.user_id,
          `⏹ **PhantomCast Session Complete** for **$${latest.token_symbol}**.`,
          { parse_mode: 'Markdown' }
        ).catch(() => {});
        return;
      }
      if (Date.now() - spawnTimestamp < 4000 && code !== 0) {
        db.pauseStream(streamId, timeLeft);
        const kb = new InlineKeyboard().text('🔑 Update Stream Key', `update_key_${streamId}`);
        this.bot.api.sendMessage(
          latest.user_id,
          `⚠️ **Stream Paused** — RTMPS key rejected for **$${latest.token_symbol}**.`,
          { parse_mode: 'Markdown', reply_markup: kb }
        ).catch(() => {});
        return;
      }
      setTimeout(() => this.startStream(streamId), 3000);
    });
  }

  killProcessOnly(streamId) {
    const worker = runningWorkers.get(streamId);
    if (worker) {
      worker.manualStop = true;
      worker.process.kill('SIGKILL');
      runningWorkers.delete(streamId);
    }
  }

  stopStream(streamId, status = 'ended') {
    const stream = db.getStreamById(streamId);
    this.killProcessOnly(streamId);
    db.endStream(streamId, status);
    if (stream) this.cleanupUpload(stream.media_path);
  }

  swapMedia(streamId, mediaPath) {
    const prev = db.getStreamById(streamId);
    db.updateStreamMedia(streamId, mediaPath);
    if (prev && prev.media_path !== mediaPath) this.cleanupUpload(prev.media_path);
    const stream = db.getStreamById(streamId);
    if (stream && stream.status === 'live') this.startStream(streamId);
  }

  recoverAll() {
    for (const s of db.getRecoverableStreams()) this.startStream(s.id);
  }

  stopAllForShutdown() {
    for (const streamId of [...runningWorkers.keys()]) {
      this.killProcessOnly(streamId);
    }
  }

  getActiveCount() {
    return runningWorkers.size;
  }
}

module.exports = StreamManager;
