// server/scripts/run_benchmarks.js
// Controlled local benchmark suite against isolated MongoDB and localhost Express (port 5055).
const os = require('os');
const fs = require('fs');
const path = require('path');
const autocannon = require('autocannon');
const mongoose = require('mongoose');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

process.env.NODE_ENV = 'test';
process.env.SKIP_DOTENV = 'true';
process.env.MONGO_URI = process.env.BENCH_MONGO_URI || 'mongodb://127.0.0.1:27017/vanishlink_bench';
process.env.PORT = '5055';
process.env.JWT_SECRET = 'vanishlink-benchmark-jwt-secret-min-32-chars';
process.env.ADMIN_SECURITY_KEY = 'vanishlink-benchmark-admin-key';

const { server, connectDB, disconnectDB } = require('../index');
const User = require('../models/User');
const Link = require('../models/Link');
const AnalyticsEvent = require('../models/AnalyticsEvent');
const { signToken } = require('../routes/authRoutes');

const EVIDENCE_DIR = path.resolve(__dirname, '../../evidence');

function runAutocannon(opts) {
  return new Promise((resolve, reject) => {
    const instance = autocannon(opts, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
    autocannon.track(instance, { renderProgressBar: false, renderResultsTable: false });
  });
}

function summarizeResult(name, result, connections) {
  return {
    name,
    url: result.url,
    method: result.requests ? undefined : undefined,
    connections,
    durationSec: result.duration,
    totalRequests: result.requests.total,
    reqPerSecAvg: result.requests.average,
    reqPerSecMax: result.requests.max,
    latencyAvgMs: result.latency.average,
    latencyMedianMs: result.latency.p50,
    latencyP90Ms: result.latency.p90,
    latencyP975Ms: result.latency.p97_5,
    latencyP99Ms: result.latency.p99,
    latencyMaxMs: result.latency.max,
    throughputMbPerSec: Number((result.throughput.average / (1024 * 1024)).toFixed(2)),
    status2xx: result['2xx'],
    non2xx: result.non2xx,
    errors: result.errors,
    timeouts: result.timeouts,
  };
}

function writeJson(filename, payload) {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE_DIR, filename), JSON.stringify(payload, null, 2));
}

async function main() {
  await connectDB(process.env.MONGO_URI);
  await mongoose.connection.db.dropDatabase();

  // Ensure schema indexes exist cleanly before explain / benchmark runs
  await Promise.all([Link.syncIndexes(), AnalyticsEvent.syncIndexes(), User.syncIndexes()]);

  const benchUser = await User.create({
    name: 'Bench User',
    email: 'bench@vanishlink.test',
    password: 'BenchPassword123',
    role: 'user',
  });
  const token = signToken(benchUser);

  const primaryLink = await Link.create({
    title: 'Benchmark Unlimited Redirect',
    slug: 'benchmark-link',
    targetUrl: 'https://example.com/bench-target',
    ownerEmail: benchUser.email,
    createdBy: benchUser._id,
    visibility: 'public',
    status: 'active',
    isOneTime: false,
    maxClicks: 0,
    showPreview: false,
  });

  // Seed 50 dashboard links + 250 analytics events for realistic dashboard/analytics aggregation
  const extraLinks = [];
  for (let i = 0; i < 50; i += 1) {
    extraLinks.push({
      title: `Dashboard Bench Link ${i}`,
      slug: `bench-list-${i}`,
      targetUrl: `https://example.com/list-${i}`,
      ownerEmail: benchUser.email,
      createdBy: benchUser._id,
      visibility: i % 2 === 0 ? 'public' : 'private',
      status: 'active',
      clicks: i,
    });
  }
  const insertedLinks = await Link.insertMany(extraLinks);
  const events = [];
  for (let i = 0; i < 250; i += 1) {
    const link = insertedLinks[i % insertedLinks.length];
    events.push({
      link: link._id,
      slug: link.slug,
      ip: `203.0.113.${(i % 50) + 1}`,
      userAgent: i % 3 === 0 ? 'Mobile Safari' : 'Mozilla/5.0 Desktop',
      deviceType: i % 3 === 0 ? 'mobile' : 'desktop',
      country: i % 4 === 0 ? 'IN' : 'US',
      createdAt: new Date(Date.now() - (i % 7) * 86400000),
    });
  }
  await AnalyticsEvent.insertMany(events);

  await new Promise((resolve) => server.listen(5055, '127.0.0.1', resolve));
  console.log('Benchmark server listening on http://127.0.0.1:5055');

  const baseUrl = 'http://127.0.0.1:5055';

  // 1. Health endpoint C=25
  const healthRes = await runAutocannon({ url: `${baseUrl}/api/health`, connections: 25, duration: 5 });
  const healthSummary = summarizeResult('GET /api/health', healthRes, 25);
  writeJson('benchmark_health_c25.json', healthSummary);

  // 2. Redirect endpoint /r/benchmark-link at C=10, C=25, C=50
  const c10Res = await runAutocannon({ url: `${baseUrl}/r/benchmark-link`, connections: 10, duration: 5 });
  const c10Summary = summarizeResult('GET /r/:slug', c10Res, 10);
  writeJson('benchmark_c10.json', c10Summary);

  const c25Res = await runAutocannon({ url: `${baseUrl}/r/benchmark-link`, connections: 25, duration: 5 });
  const c25Summary = summarizeResult('GET /r/:slug', c25Res, 25);
  writeJson('benchmark_c25.json', c25Summary);

  const c50Res = await runAutocannon({ url: `${baseUrl}/r/benchmark-link`, connections: 50, duration: 5 });
  const c50Summary = summarizeResult('GET /r/:slug', c50Res, 50);
  writeJson('benchmark_c50.json', c50Summary);

  // 3. Link metadata lookup /api/links/:slug
  const metaRes = await runAutocannon({ url: `${baseUrl}/api/links/benchmark-link`, connections: 25, duration: 5 });
  const metaSummary = summarizeResult('GET /api/links/:slug', metaRes, 25);

  // 4. Authenticated Dashboard link listing GET /api/links
  const listRes = await runAutocannon({
    url: `${baseUrl}/api/links`,
    connections: 25,
    duration: 5,
    headers: { Authorization: `Bearer ${token}` },
  });
  const listSummary = summarizeResult('GET /api/links', listRes, 25);

  // 5. Authenticated Analytics aggregation GET /api/analytics
  const analyticsRes = await runAutocannon({
    url: `${baseUrl}/api/analytics`,
    connections: 25,
    duration: 5,
    headers: { Authorization: `Bearer ${token}` },
  });
  const analyticsSummary = summarizeResult('GET /api/analytics', analyticsRes, 25);

  // 6. Authenticated Link Creation POST /api/links
  const postPayload = JSON.stringify({
    targetUrl: 'https://example.com/bench-created',
    title: 'Bench Created Link',
  });
  const createRes = await runAutocannon({
    url: `${baseUrl}/api/links`,
    method: 'POST',
    connections: 10,
    duration: 5,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: postPayload,
  });
  const createSummary = summarizeResult('POST /api/links', createRes, 10);

  // Verify index executionStats on live schemas
  const linksCol = mongoose.connection.db.collection('links');
  const analyticsCol = mongoose.connection.db.collection('analyticsevents');

  const explainOwner = await linksCol
    .find({ ownerEmail: benchUser.email })
    .sort({ createdAt: -1 })
    .explain('executionStats');
  const explainCreatedBy = await linksCol
    .find({ createdBy: benchUser._id })
    .sort({ createdAt: -1 })
    .explain('executionStats');
  const explainPublic = await linksCol
    .find({ visibility: 'public', status: 'active' })
    .sort({ createdAt: -1 })
    .explain('executionStats');
  const explainAnalytics = await analyticsCol
    .find({ link: { $in: [primaryLink._id, insertedLinks[0]._id] }, createdAt: { $gte: new Date(Date.now() - 7 * 86400000) } })
    .sort({ createdAt: -1 })
    .explain('executionStats');

  const summary = {
    recordedAt: new Date().toISOString(),
    system: {
      os: `${os.type()} ${os.release()} (${os.arch()})`,
      cpu: os.cpus()[0]?.model || 'unknown',
      cpuCores: os.cpus().length,
      ramGb: Math.round(os.totalmem() / (1024 ** 3)),
      nodeVersion: process.version,
      db: 'MongoDB 8.3.3 standalone (127.0.0.1:27017)',
      loadTestingTool: 'Autocannon v8.0.0',
    },
    conditions: {
      nodeEnv: 'test',
      rateLimitersBypassed: true,
      ipAutoBlockingBypassed: true,
      note: 'Executed against localhost (127.0.0.1:5055) with NODE_ENV=test so rate limiters and burst IP blocker did not throttle single-IP load generation; production single-IP rates are bounded by SystemSettings limits.',
    },
    benchmarks: [
      healthSummary,
      c10Summary,
      c25Summary,
      c50Summary,
      metaSummary,
      listSummary,
      analyticsSummary,
      createSummary,
    ],
    indexVerification: {
      linksOwnerSort: {
        stage: explainOwner.executionStats.executionStages.stage,
        inputStage: explainOwner.executionStats.executionStages.inputStage?.stage,
        indexName: explainOwner.executionStats.executionStages.inputStage?.indexName,
        totalDocsExamined: explainOwner.executionStats.totalDocsExamined,
      },
      linksCreatedBySort: {
        stage: explainCreatedBy.executionStats.executionStages.stage,
        inputStage: explainCreatedBy.executionStats.executionStages.inputStage?.stage,
        indexName: explainCreatedBy.executionStats.executionStages.inputStage?.indexName,
        totalDocsExamined: explainCreatedBy.executionStats.totalDocsExamined,
      },
      linksPublicSort: {
        stage: explainPublic.executionStats.executionStages.stage,
        inputStage: explainPublic.executionStats.executionStages.inputStage?.stage,
        indexName: explainPublic.executionStats.executionStages.inputStage?.indexName,
        totalDocsExamined: explainPublic.executionStats.totalDocsExamined,
      },
      analyticsLinkSort: {
        stage: explainAnalytics.executionStats.executionStages.stage,
        inputStage: explainAnalytics.executionStats.executionStages.inputStage?.stage,
        indexName: explainAnalytics.executionStats.executionStages.inputStage?.indexName,
        totalDocsExamined: explainAnalytics.executionStats.totalDocsExamined,
      },
    },
  };

  writeJson('benchmark_summary.json', summary);

  // 7. Run concurrency experiment C=2, 10, 25, 50, 100 against live :5055 Express server asynchronously so event loop stays responsive
  const { stdout: concStdout, stderr: concStderr } = await execFileAsync(
    process.execPath,
    [path.resolve(__dirname, '../tests/concurrency_experiment.js'), path.join(EVIDENCE_DIR, 'concurrency_patched.json')],
    {
      env: {
        ...process.env,
        MONGO_URI: process.env.MONGO_URI,
        BASE_URL: baseUrl,
      },
    }
  );
  if (concStdout) console.log(concStdout);
  if (concStderr) console.error(concStderr);

  await new Promise((resolve) => server.close(resolve));
  await disconnectDB();
  console.log('Benchmark and concurrency experiment complete.');
}

main().catch(async (err) => {
  console.error('Benchmark harness failed:', err);
  await disconnectDB().catch(() => {});
  process.exit(1);
});
