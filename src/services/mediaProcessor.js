const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const UPLOADS_DIR = path.join(__dirname, '../../storage/uploads');

function runFFmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-y', ...args]);
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => code === 0 ? resolve() : reject(new Error(stderr.slice(-300))));
  });
}

async function normalizeVideo(inputPath, tag) {
  const outputPath = path.join(UPLOADS_DIR, `norm_${tag}_${Date.now()}.mp4`);
  await runFFmpeg([
    '-i', inputPath,
    '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,fps=30',
    '-c:v', 'libx264', '-preset', 'fast', '-b:v', '2500k', '-pix_fmt', 'yuv420p', '-g', '60',
    '-f', 'lavfi', '-t', '1', '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
    '-map', '0:v:0', '-map', '0:a:0?', '-map', '1:a:0', '-shortest',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', outputPath,
  ]);
  if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
  return outputPath;
}

async function createImageAudioLoop(imagePath, audioPath, tag) {
  const outputPath = path.join(UPLOADS_DIR, `imgloop_${tag}_${Date.now()}.mp4`);
  await runFFmpeg([
    '-loop', '1', '-i', imagePath, '-i', audioPath,
    '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,fps=30',
    '-c:v', 'libx264', '-preset', 'fast', '-tune', 'stillimage', '-b:v', '2000k', '-pix_fmt', 'yuv420p', '-g', '60',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-shortest', outputPath,
  ]);
  if (fs.existsSync(imagePath)) fs.unlinkSync(imagePath);
  if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath);
  return outputPath;
}

module.exports = { normalizeVideo, createImageAudioLoop };
