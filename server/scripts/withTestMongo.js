// server/scripts/withTestMongo.js
// Runs a test command with the configured MongoDB instance if reachable, or starts
// an isolated temporary local `mongod` instance for the command's lifetime when
// targeting localhost and no daemon is currently listening.
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const MONGOD_CANDIDATES = [
  process.env.MONGOD_BIN,
  'mongod',
  '/opt/homebrew/bin/mongod',
  '/usr/local/bin/mongod',
].filter(Boolean);

function parseCliArgs(argv) {
  let envVar = 'MONGO_URI';
  let defaultUri = 'mongodb://127.0.0.1:27017/vanishlink_test';
  const rest = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '--env' && argv[i + 1]) {
      envVar = argv[i + 1];
      i += 1;
      continue;
    }
    if (arg === '--default-uri' && argv[i + 1]) {
      defaultUri = argv[i + 1];
      i += 1;
      continue;
    }
    rest.push(...argv.slice(i));
    break;
  }

  return { envVar, defaultUri, commandArgs: rest };
}

function canConnectTcp(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port: Number(port) });
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function findMongodBinary() {
  for (const candidate of MONGOD_CANDIDATES) {
    if (path.isAbsolute(candidate)) {
      if (fs.existsSync(candidate)) return candidate;
      continue;
    }
    const probe = spawnSync('which', [candidate], { encoding: 'utf8' });
    if (probe.status === 0 && probe.stdout.trim()) {
      return probe.stdout.trim();
    }
  }
  return null;
}

function spawnTarget(commandArgs, extraEnv) {
  const [cmd, ...args] = commandArgs;
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      stdio: 'inherit',
      env: { ...process.env, ...extraEnv },
      shell: process.platform === 'win32',
    });
    const forward = (sig) => {
      if (!child.killed) child.kill(sig);
    };
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);
    child.on('exit', (code, signal) => {
      process.off('SIGINT', forward);
      process.off('SIGTERM', forward);
      resolve({ code: code ?? (signal ? 1 : 0) });
    });
  });
}

async function main() {
  const { envVar, defaultUri, commandArgs } = parseCliArgs(process.argv.slice(2));
  if (commandArgs.length === 0) {
    console.error('Usage: node withTestMongo.js [--env VAR] [--default-uri URI] -- <cmd...>');
    process.exit(2);
  }

  const targetUri = process.env[envVar] || defaultUri;
  let parsed;
  try {
    parsed = new URL(targetUri);
  } catch {
    console.error(`Invalid MongoDB URI in ${envVar}.`);
    process.exit(1);
  }

  const hostname = parsed.hostname;
  const port = parsed.port || '27017';
  const isLocal = LOCAL_HOSTS.has(hostname) && !targetUri.startsWith('mongodb+srv://');

  // Passthrough immediately when targeting remote cluster or an already running local MongoDB.
  if (!isLocal || (await canConnectTcp(hostname === '::1' ? '::1' : '127.0.0.1', port))) {
    const { code } = await spawnTarget(commandArgs, { [envVar]: targetUri });
    process.exit(code);
  }

  const mongodBin = findMongodBinary();
  if (!mongodBin) {
    console.error(
      `No MongoDB daemon listening on ${hostname}:${port} and no local 'mongod' binary was found.\n` +
        `Start MongoDB locally or pass ${envVar}=mongodb://... to run tests.`
    );
    process.exit(1);
  }

  const tempPort = await getFreePort();
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vanishlink_ephemeral_mongo_'));
  const logPath = path.join(dbDir, 'mongod.log');

  const mongod = spawn(
    mongodBin,
    ['--dbpath', dbDir, '--port', String(tempPort), '--bind_ip', '127.0.0.1', '--logpath', logPath, '--quiet'],
    { stdio: 'ignore' }
  );

  const cleanup = async () => {
    if (!mongod.killed) {
      mongod.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 350));
    }
    try {
      fs.rmSync(dbDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race on exit
    }
  };

  let ready = false;
  for (let i = 0; i < 40; i += 1) {
    if (mongod.exitCode !== null) break;
    if (await canConnectTcp('127.0.0.1', tempPort, 250)) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  if (!ready) {
    console.error(`Failed to start temporary local mongod for tests (log: ${logPath}).`);
    await cleanup();
    process.exit(1);
  }

  parsed.hostname = '127.0.0.1';
  parsed.port = String(tempPort);
  const isolatedUri = parsed.toString();

  let exitCode = 1;
  try {
    const extraEnv = {
      [envVar]: isolatedUri,
      MONGO_URI: envVar === 'MONGO_URI' ? isolatedUri : process.env.MONGO_URI || isolatedUri,
    };
    const result = await spawnTarget(commandArgs, extraEnv);
    exitCode = result.code;
  } finally {
    await cleanup();
  }

  process.exit(exitCode);
}

main().catch((err) => {
  console.error('withTestMongo error:', err.message);
  process.exit(1);
});
