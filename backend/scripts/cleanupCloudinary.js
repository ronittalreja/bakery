const cloudinary = require('cloudinary').v2;
require('dotenv').config();

// Configure Cloudinary
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

const PREFIX = 'monginis/'; // covers monginis/stores/<storeId>/<type>/ and legacy flat folders

/**
 * Clean up old files from Cloudinary
 * @param {number} daysOld - Delete files older than this many days (default: 7)
 */
async function cleanupCloudinary(daysOld = 7) {
  try {
    console.log('🧹 Starting Cloudinary cleanup...');
    console.log(`📅 Deleting files older than ${daysOld} days`);

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - daysOld);

    console.log(`🕐 Cutoff date: ${cutoffDate.toISOString()}`);

    let totalDeleted = 0;
    let totalErrors = 0;
    let totalScanned = 0;

    // Paginate through ALL resources under the stores prefix
    let nextCursor = null;
    do {
      const result = await cloudinary.api.resources({
        type: 'upload',
        prefix: PREFIX,
        resource_type: 'raw',
        max_results: 500,
        next_cursor: nextCursor || undefined
      });

      totalScanned += result.resources.length;
      const oldFiles = result.resources.filter(
        (r) => new Date(r.created_at) < cutoffDate
      );

      console.log(`� Scanned ${result.resources.length} (total ${totalScanned}), ${oldFiles.length} older than ${daysOld}d`);

      // Delete in parallel batches — sequential deletes take hours on large libraries
      const CONCURRENCY = 10;
      for (let i = 0; i < oldFiles.length; i += CONCURRENCY) {
        const batch = oldFiles.slice(i, i + CONCURRENCY);
        const results = await Promise.allSettled(
          batch.map((file) =>
            cloudinary.uploader.destroy(file.public_id, { resource_type: 'raw' })
          )
        );
        results.forEach((res, j) => {
          const file = batch[j];
          if (res.status === 'fulfilled' && ['ok', 'not found'].includes(res.value.result)) {
            totalDeleted++;
          } else {
            const reason = res.status === 'rejected' ? res.reason?.message : res.value?.result;
            console.log(`⚠️  Failed to delete: ${file.public_id} - ${reason}`);
            totalErrors++;
          }
        });
      }

      nextCursor = result.next_cursor || null;
    } while (nextCursor);

    console.log('\n=== CLEANUP SUMMARY ===');
    console.log(`📊 Total scanned: ${totalScanned}`);
    console.log(`✅ Total files deleted: ${totalDeleted}`);
    console.log(`❌ Total errors: ${totalErrors}`);
    console.log('🧹 Cloudinary cleanup completed');

    return { success: true, totalScanned, totalDeleted, totalErrors };

  } catch (error) {
    console.error('❌ Cloudinary cleanup failed:', error);
    return { success: false, error: error.message };
  }
}

// Run cleanup if called directly
if (require.main === module) {
  const daysOld = process.argv[2] ? parseInt(process.argv[2]) : 7;
  cleanupCloudinary(daysOld)
    .then((result) => {
      if (result.success) {
        console.log('\n✅ Cleanup completed successfully');
        process.exit(0);
      } else {
        console.log('\n❌ Cleanup failed');
        process.exit(1);
      }
    })
    .catch((error) => {
      console.error('❌ Fatal error:', error);
      process.exit(1);
    });
}

module.exports = cleanupCloudinary;
