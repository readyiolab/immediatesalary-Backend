/**
 * Apply browser CORS rules to the S3 bucket (required for direct uploads).
 *
 * Usage: node scripts/apply-s3-cors.js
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

const corsTemplatePath = path.join(__dirname, 's3-cors.example.json');

async function main() {
  if (!awsBucket) {
    console.error('Missing AWS_BUCKET in .env');
    process.exit(1);
  }

  const rules = JSON.parse(fs.readFileSync(corsTemplatePath, 'utf8'));
  const origins = new Set(rules[0].AllowedOrigins);

  origins.add('http://localhost:5173');
  origins.add('http://127.0.0.1:5173');
  origins.add('http://localhost:5174');
  origins.add('http://127.0.0.1:5174');
  const frontendUrls = String(process.env.FRONTEND_URL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  frontendUrls.forEach((origin) => origins.add(origin));

  rules[0].AllowedOrigins = [...origins].filter(Boolean);

  const s3Options = { region: awsRegion || 'ap-south-1' };
  if (awsAccessKey && awsSecretKey) {
    s3Options.accessKeyId = awsAccessKey;
    s3Options.secretAccessKey = awsSecretKey;
  }
  const s3 = new AWS.S3(s3Options);

  await s3
    .putBucketCors({
      Bucket: awsBucket,
      CORSConfiguration: { CORSRules: rules },
    })
    .promise();

  console.log(`✅ S3 CORS applied to bucket: ${awsBucket}`);
  console.log('Allowed origins:', rules[0].AllowedOrigins.join(', '));
}

main().catch((err) => {
  console.error('Failed to apply S3 CORS:', err.message);
  process.exit(1);
});
