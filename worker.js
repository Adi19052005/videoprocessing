require('dotenv').config();
const mongoose = require('mongoose');

const Video = require('./models/videoSchema');
const Notification = require('./models/notificationSchema');
const User = require('./models/userSchema');
const { processVideo } = require('./utils/transcoder');

const MONGO_URI = process.env.MONGO_URI;

const runWorker = async () => {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Worker connected to MongoDB');

    const stream = Video.watch([
      { $match: { operationType: 'insert' } }
    ]);

    stream.on('change', async (change) => {
      const videoId = change.documentKey._id;

      const video = await Video.findOneAndUpdate(
        { _id: videoId, status: 'PENDING' },
        { status: 'PROCESSING' },
        { new: true }
      );

      if (!video) return;

      try {
        console.log(`Processing started: ${video.title}`);

        const hlsKey = await processVideo(video);

        video.status = 'COMPLETED';
        video.hlsKey = hlsKey;              // ✅ FIXED
        video.retryCount = 0;

        if (!video.notified) {
          const owner = await User.findById(video.owner);

          if (owner?.followers?.length) {
            const notifications = owner.followers.map(followerId => ({
              recipient: followerId,
              sender: video.owner,
              video: video._id,
              type: 'NEW_VIDEO'
            }));

            await Notification.insertMany(notifications);
            console.log(`Notified ${notifications.length} followers`);
          }

          video.notified = true;
        }

        await video.save();

        console.log(`Processing completed: ${video.title}`);

      } catch (err) {
        console.error(`Processing failed for ${video._id}`, err);

        video.retryCount = (video.retryCount || 0) + 1;

        const maxRetries = video.maxRetries ?? 3;  

        if (video.retryCount < maxRetries) {
          video.status = 'PENDING';
          console.log(
            `Retrying ${video.title} (${video.retryCount}/${maxRetries})`
          );
        } else {
          video.status = 'FAILED';
          console.log(`Max retries reached for ${video.title}`);
        }

        await video.save();
      }
    });

    stream.on('error', (err) => {
      console.error('Change Stream Error:', err);
    });

  } catch (err) {
    console.error('Worker startup failed', err);
    process.exit(1);
  }
};

runWorker();
