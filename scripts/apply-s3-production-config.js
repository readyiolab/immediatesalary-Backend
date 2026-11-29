/**
 * Apply production S3 bucket settings:
 * - Versioning enabled
 * - Default encryption SSE-S3 (AES256)
 * - Lifecycle rules (noncurrent version expiry, abort stale multipart)
 *
 * Usage: npm run s3:production
 *
 * Requires IAM: s3:PutBucketVersioning, PutEncryptionConfiguration,
 * PutLifecycleConfiguration, PutBucketCORS (optional second step via s3:cors)
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const AWS = require('aws-sdk');
const fs = require('fs');
const path = require('path');
const {
  awsAccessKey,
  awsSecretKey,
  awsRegion,
  awsBucket,
} = require('../config/dotenvConfig');

const lifecyclePath = path.join(__dirname, 's3-lifecycle.example.json');

async function main() {
  if (!awsBucket) {
    console.error('Missing AWS_BUCKET in .env');
    process.exit(1);
  }

  const s3Options = { region: awsRegion || 'ap-south-1' };
  if (awsAccessKey && awsSecretKey) {
    s3Options.accessKeyId = awsAccessKey;
    s3Options.secretAccessKey = awsSecretKey;
  }
  const s3 = new AWS.S3(s3Options);

  console.log(`Configuring bucket: ${awsBucket} (${awsRegion})`);

  await s3
    .putBucketVersioning({
      Bucket: awsBucket,
      VersioningConfiguration: { Status: 'Enabled' },
    })
    .promise();
  console.log('✅ Versioning: Enabled');

  await s3
    .putBucketEncryption({
      Bucket: awsBucket,
      ServerSideEncryptionConfiguration: {
        Rules: [
          {
            ApplyServerSideEncryptionByDefault: {
              SSEAlgorithm: 'AES256',
            },
            BucketKeyEnabled: true,
          },
        ],
      },
    })
    .promise();
  console.log('✅ Default encryption: SSE-S3 (AES256)');

  const lifecycle = JSON.parse(fs.readFileSync(lifecyclePath, 'utf8'));
  await s3
    .putBucketLifecycleConfiguration({
      Bucket: awsBucket,
      LifecycleConfiguration: lifecycle,
    })
    .promise();
  console.log('✅ Lifecycle rules applied');

  console.log('\nVisibility policy (application code):');
  console.log('  PUBLIC  → lendigo-microcare/customers/*/selfies/*');
  console.log('  PRIVATE → all other categories (use GET /upload/access-url for signed URLs)');
  console.log('\nNext: npm run s3:cors  (if not already applied for browser uploads)');
}

main().catch((err) => {
  console.error('Failed to apply S3 production config:', err.message);
  process.exit(1);
});
