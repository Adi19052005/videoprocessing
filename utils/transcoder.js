const ffmpeg = require('fluent-ffmpeg');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Video = require('../models/videoSchema');
const { pipeline } = require('stream/promises');
const { GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const s3 = require('../config/s3');

ffmpeg.setFfmpegPath('C:/Users/Aditya Solunke/OneDrive/Desktop/ffmpeg/bin/ffmpeg.exe');
ffmpeg.setFfprobePath('C:/Users/Aditya Solunke/OneDrive/Desktop/ffmpeg/bin/ffprobe.exe');

const getKeyInfoFromUrl = (url) => {
  const pathname = new URL(url).pathname.substring(1);
  const filename = pathname.split('/').pop();
  const uuid = filename.split('.')[0];
  return { rawKey: pathname, uuid };
};

const ensureDir = (dir) => fs.mkdirSync(dir, { recursive: true });

const variants = [
  { name: '360p', width: 640, height: 360, bitrate: '800k' },
  { name: '480p', width: 854, height: 480, bitrate: '1400k' },
  { name: '720p', width: 1280, height: 720, bitrate: '2800k' }
];

const processVideo = async (video) => {
  const { rawKey, uuid } = getKeyInfoFromUrl(video.rawS3Url);

  const tempDir = path.join(__dirname, '../temp');
  const logDir = path.join(tempDir, 'logs');
  const tempInput = path.join(tempDir, `${uuid}.mp4`);
  const outputDir = path.join(tempDir, `${uuid}-hls`);
  const logFile = path.join(logDir, `${uuid}.log`);

  ensureDir(tempDir);
  ensureDir(logDir);
  ensureDir(outputDir);

  const log = (msg) => {
    fs.appendFileSync(logFile, msg + '\n');
    console.log(msg);
  };

  log(`PROCESSING ${uuid}`);

  const response = await s3.send(
    new GetObjectCommand({
      Bucket: process.env.RAW_BUCKET_NAME,
      Key: rawKey
    })
  );

  await pipeline(response.Body, fs.createWriteStream(tempInput));

  for (const v of variants) {
    const variantDir = path.join(outputDir, v.name);
    ensureDir(variantDir);

    await new Promise((resolve, reject) => {
      ffmpeg(tempInput)
        .videoCodec('libx264')
        .audioCodec('aac')
        .videoBitrate(v.bitrate)
        .size(`${v.width}x${v.height}`)
        .outputOptions([
          '-preset veryfast',
          '-pix_fmt yuv420p',
          '-profile:v main',
          `-vf scale=${v.width}:${v.height}:force_original_aspect_ratio=decrease,pad=${v.width}:${v.height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
          '-start_number 0',
          '-hls_time 10',
          '-hls_list_size 0',
          '-f hls'
        ])
        .output(path.join(variantDir, 'index.m3u8'))
        .on('error', reject)
        .on('end', resolve)
        .run();
    });
  }

  let master = '#EXTM3U\n#EXT-X-VERSION:3\n';

  variants.forEach(v => {
    master += `#EXT-X-STREAM-INF:BANDWIDTH=${parseInt(v.bitrate) * 1000},RESOLUTION=${v.width}x${v.height}\n${v.name}/index.m3u8\n`;
  });

  fs.writeFileSync(path.join(outputDir, 'master.m3u8'), master);

  const baseKey = `videos/${uuid}/`;

  const uploadDir = async (dir, prefix = '') => {
    for (const file of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, file);
      const key = `${baseKey}${prefix}${file}`;

      if (fs.statSync(fullPath).isDirectory()) {
        await uploadDir(fullPath, `${prefix}${file}/`);
      } else {
        await s3.send(
          new PutObjectCommand({
            Bucket: process.env.PROCESSED_BUCKET_NAME,
            Key: key,
            Body: fs.createReadStream(fullPath),
            ContentType: file.endsWith('.m3u8')
              ? 'application/vnd.apple.mpegurl'
              : 'video/mp2t'
          })
        );
      }
    }
  };

  await uploadDir(outputDir);

  const hlsKey = `${baseKey}master.m3u8`;

  await Video.findByIdAndUpdate(video._id, {
    hlsKey,
    status: 'COMPLETED'
  });

  fs.rmSync(tempInput, { force: true });
  fs.rmSync(outputDir, { recursive: true, force: true });

  log(`DONE ${uuid}`);

  return hlsKey;
};

module.exports = { processVideo };
