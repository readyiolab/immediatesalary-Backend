/**
 * Immediate Salary - S3 Connectivity Verification Script
 * Run this on the EC2 instance to verify IAM role (InstantRupiyaEC2S3Role) permissions:
 *   node scripts/verify-s3-connectivity.js
 */

require('dotenv').config();
const AWS = require('aws-sdk');
const {
  awsAccessKey,
  awsSecretKey,
  awsRegion,
  awsBucket,
} = require('../config/dotenvConfig');

async function testS3() {
  console.log('\n=== Immediate Salary S3 Verification ===');
  console.log(`Bucket Name: ${awsBucket || '❌ NOT SET'}`);
  console.log(`AWS Region:  ${awsRegion || '❌ NOT SET'}`);

  if (!awsBucket) {
    console.error('❌ Error: AWS_BUCKET is not set in .env');
    process.exit(1);
  }

  const s3Options = {
    region: awsRegion || 'ap-south-1',
    signatureVersion: 'v4',
  };

  if (awsAccessKey && awsSecretKey) {
    console.log('Auth Mode:   Static IAM User credentials (AWS_ACCESS_KEY / AWS_SECRET_KEY)');
    s3Options.accessKeyId = awsAccessKey;
    s3Options.secretAccessKey = awsSecretKey;
  } else {
    console.log('Auth Mode:   IAM Role / EC2 Instance Profile (InstantRupiyaEC2S3Role)');
  }

  const s3 = new AWS.S3(s3Options);

  try {
    console.log('\n1. Checking bucket access (headBucket)...');
    await s3.headBucket({ Bucket: awsBucket }).promise();
    console.log(`✅ Success: Bucket "${awsBucket}" exists and is accessible.`);

    console.log('\n2. Testing write permission (PutObject)...');
    const testKey = `instant-rupiya/diagnostics/test-${Date.now()}.txt`;
    await s3
      .putObject({
        Bucket: awsBucket,
        Key: testKey,
        Body: Buffer.from('Immediate Salary S3 Healthcheck passed at ' + new Date().toISOString()),
        ContentType: 'text/plain',
      })
      .promise();
    console.log(`✅ Success: Uploaded test object to "${testKey}"`);

    console.log('\n3. Testing read permission (GetObject)...');
    const getRes = await s3.getObject({ Bucket: awsBucket, Key: testKey }).promise();
    console.log(`✅ Success: Read test object content: "${getRes.Body.toString()}"`);

    console.log('\n4. Cleaning up test object (DeleteObject)...');
    await s3.deleteObject({ Bucket: awsBucket, Key: testKey }).promise();
    console.log(`✅ Success: Deleted test object.`);

    console.log('\n5. Testing Presigned POST generation (createPresignedPost)...');
    const s3Service = require('../services/infra/s3Service');
    const presigned = await s3Service.createPresignedPost(99999, 'selfies', {
      originalName: 'test.jpg',
      contentType: 'image/jpeg',
    });
    console.log(`✅ Success: Presigned POST generated:`, {
      uploadUrl: presigned.uploadUrl,
      fieldsKey: presigned.fields?.key,
    });

    console.log('\n🎉 ALL S3 TESTS PASSED! Your S3 setup with InstantRupiyaEC2S3Role is 100% working.\n');
  } catch (err) {
    console.error('\n❌ S3 Verification Failed:');
    console.error(`Error Code:    ${err.code || 'UNKNOWN'}`);
    console.error(`Error Message: ${err.message}`);
    if (err.code === 'NotFound' || err.statusCode === 404) {
      console.error(`👉 Tip: The bucket "${awsBucket}" does not exist in region "${awsRegion}". Please verify the bucket name.`);
    } else if (err.code === 'Forbidden' || err.statusCode === 403) {
      console.error(`👉 Tip: Access denied. Make sure InstantRupiyaEC2S3Role has AmazonS3FullAccess or s3:PutObject, s3:GetObject, s3:DeleteObject, s3:ListBucket permissions on arn:aws:s3:::${awsBucket} and arn:aws:s3:::${awsBucket}/*`);
    } else if (err.code === 'CredentialsError') {
      console.error(`👉 Tip: Could not load credentials. If running on EC2, ensure the IAM Role is attached in EC2 → Actions → Security → Modify IAM role.`);
    }
    process.exit(1);
  }
}

testS3();
