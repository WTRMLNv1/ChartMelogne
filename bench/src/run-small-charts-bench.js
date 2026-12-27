import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn, execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distDir = path.resolve(__dirname, '../dist');

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
};

const COUNTS = process.argv.includes('--counts')
  ? process.argv[process.argv.indexOf('--counts') + 1].split(',').map(Number)
  : [0, 1, 50, 200];
const RUNS = process.argv.includes('--runs')
  ? parseInt(process.argv[process.argv.indexOf('--runs') + 1], 10)
  : 5;

const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const OUT_PATH = process.argv.includes('--out')
  ? path.resolve(process.argv[process.argv.indexOf('--out') + 1])
  : path.resolve(__dirname, '../results/small-charts-web.json');
const EXTRA_QUERY = process.argv.includes('--query')
  ? '&' + process.argv[process.argv.indexOf('--query') + 1]
  : '';

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let reqPath = (req.url || '/').split('?')[0];
      if (reqPath === '/') reqPath = '/small-charts.html';
      const filePath = path.join(distDir, reqPath);
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(filePath).pipe(res);
      } else {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function getProcessTreeStats(rootPid) {
  try {
    // Use msedge process list + parent map from a single CIM query; skip Get-Counter inside the tight idle boundary
    const ps = `$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId -Filter "Name='msedge.exe'"; $byParent = @{}; foreach ($p in $all) { $k = [int]$p.ParentProcessId; if (-not $byParent.ContainsKey($k)) { $byParent[$k] = @() }; $byParent[$k] += [int]$p.ProcessId }; $ids = New-Object System.Collections.Generic.List[int]; $q = New-Object System.Collections.Generic.Queue[int]; $q.Enqueue(${rootPid}); while ($q.Count -gt 0) { $cur = $q.Dequeue(); if (-not $ids.Contains($cur)) { $ids.Add($cur); if ($byParent.ContainsKey($cur)) { foreach ($ch in $byParent[$cur]) { $q.Enqueue($ch) } } } }; $procs = Get-Process -Id $ids -ErrorAction SilentlyContinue; $ws = ($procs | Measure-Object -Property WorkingSet64 -Sum).Sum; $pm = ($procs | Measure-Object -Property PrivateMemorySize64 -Sum).Sum; $cpu = ($procs | Measure-Object -Property CPU -Sum).Sum; @{ count = $procs.Count; ws_mb = [math]::Round($ws / 1MB, 2); pm_mb = [math]::Round($pm / 1MB, 2); cpu_s = [math]::Round($cpu, 4); ids = @($ids) } | ConvertTo-Json -Compress`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      timeout: 15000,
    }).trim();
    if (!out) return null;
    return JSON.parse(out);
  } catch (err) {
    console.error('  getProcessTreeStats error:', err.message);
    return null;
  }
}

function getGpuMemoryForPids(ids) {
  if (!ids || ids.length === 0) return { gpu_shared_mb: null, gpu_dedicated_mb: null };
  try {
    const pat = ids.map((id) => `pid_${id}_`).join('|');
    const ps = `$c = Get-Counter -Counter '\\GPU Process Memory(*)\\Shared Usage','\\GPU Process Memory(*)\\Dedicated Usage' -ErrorAction Stop; $s = ($c.CounterSamples | Where-Object { $_.Path -match 'shared usage' -and $_.InstanceName -match '${pat}' } | Measure-Object -Property CookedValue -Sum).Sum; $d = ($c.CounterSamples | Where-Object { $_.Path -match 'dedicated usage' -and $_.InstanceName -match '${pat}' } | Measure-Object -Property CookedValue -Sum).Sum; @{ gpu_shared_mb = $(if ($null -ne $s) { [math]::Round($s / 1MB, 2) } else { $null }); gpu_dedicated_mb = $(if ($null -ne $d) { [math]::Round($d / 1MB, 2) } else { $null }) } | ConvertTo-Json -Compress`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], {
      encoding: 'utf8',
      timeout: 15000,
    }).trim();
    if (!out) return { gpu_shared_mb: null, gpu_dedicated_mb: null };
    return JSON.parse(out);
  } catch (err) {
    console.error('  getGpuMemoryForPids error:', err.message);
    return { gpu_shared_mb: null, gpu_dedicated_mb: null };
  }
}

function runOnce(port, count, runIdx) {
  return new Promise(async (resolve, reject) => {
    const debugPort = 9300 + ((count + runIdx * 37 + Math.floor(Math.random() * 100)) % 400);
    const userDataDir = path.join(os.tmpdir(), `chartmln-edge-${process.pid}-${count}-${runIdx}-${Date.now()}`);
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}

    // Hardware-accelerated headless Edge (no SwiftShader flags)
    const browserProc = spawn(
      EDGE_PATH,
      [
        '--headless=new',
        '--disable-gpu-vsync',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
        '--use-gl=angle',
        '--use-angle=d3d11',
        '--window-size=1280,720',
        `--user-data-dir=${userDataDir}`,
        `--remote-debugging-port=${debugPort}`,
        'about:blank',
      ],
      { stdio: 'ignore' }
    );

    const cleanup = () => {
      if (process.platform === 'win32' && browserProc.pid) {
        try {
          execFileSync('taskkill', ['/F', '/T', '/PID', String(browserProc.pid)], { stdio: 'ignore' });
        } catch {}
      }
      try {
        browserProc.kill('SIGKILL');
      } catch {}
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {}
    };

    try {
      let targets = null;
      for (let attempt = 0; attempt < 40; attempt++) {
        await new Promise((r) => setTimeout(r, 250));
        try {
          const res = await fetch(`http://127.0.0.1:${debugPort}/json`);
          if (res.ok) {
            targets = await res.json();
            if (targets.some((t) => t.type === 'page')) break;
          }
        } catch {}
      }
      const pageTarget = targets?.find((t) => t.type === 'page');
      if (!pageTarget) {
        cleanup();
        return reject(new Error('Could not connect to Edge CDP target'));
      }

      const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
      let idleStartWall = null;
      let idleStartStats = null;
      let idleEndWall = null;
      let idleEndStats = null;
      let finished = false;

      const timeout = setTimeout(() => {
        if (!finished) {
          finished = true;
          try {
            ws.close();
          } catch {}
          cleanup();
          reject(new Error(`Timed out on count=${count} run=${runIdx}`));
        }
      }, 60000);

      ws.onopen = () => {
        ws.send(JSON.stringify({ id: 1, method: 'Runtime.enable' }));
        ws.send(JSON.stringify({ id: 2, method: 'Page.enable' }));
        ws.send(
          JSON.stringify({
            id: 3,
            method: 'Page.navigate',
            params: { url: `http://127.0.0.1:${port}/small-charts.html?count=${count}&bench=1${EXTRA_QUERY}` },
          })
        );
      };

      ws.onmessage = (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.method === 'Runtime.exceptionThrown') {
          console.error('  PAGE EXCEPTION:', JSON.stringify(msg.params.exceptionDetails));
        } else if (msg.method === 'Runtime.consoleAPICalled') {
          const text = msg.params.args?.map((a) => a.value ?? a.description ?? '').join(' ') || '';
          if (text !== 'BENCH_IDLE_START' && text !== 'BENCH_IDLE_END' && !text.startsWith('BENCH_RESULT:')) {
            console.log('  [page]', text);
          }
          if (text === 'BENCH_IDLE_START') {
            idleStartWall = Date.now();
            idleStartStats = getProcessTreeStats(browserProc.pid);
          } else if (text === 'BENCH_IDLE_END') {
            idleEndWall = Date.now();
            idleEndStats = getProcessTreeStats(browserProc.pid);
          } else if (text.startsWith('BENCH_RESULT:')) {
            finished = true;
            clearTimeout(timeout);
            const result = JSON.parse(text.slice('BENCH_RESULT:'.length));
            if (idleStartStats && idleEndStats && idleStartWall && idleEndWall && idleEndWall > idleStartWall) {
              const dtSec = (idleEndWall - idleStartWall) / 1000;
              const dCpuSec = Math.max(0, idleEndStats.cpu_s - idleStartStats.cpu_s);
              result.idleCpuPctSingleCore = Math.round(((dCpuSec / dtSec) * 100) * 100) / 100;
              result.processTreeWorkingSetMb = idleEndStats.ws_mb;
              result.processTreePrivateMb = idleEndStats.pm_mb;
              result.processTreeCount = idleEndStats.count;
            } else {
              result.idleCpuPctSingleCore = null;
              result.processTreeWorkingSetMb = null;
              result.processTreePrivateMb = null;
              result.processTreeCount = null;
            }
            // Measure GPU Process Memory for the Edge process tree before killing it
            const gpuMem = getGpuMemoryForPids(idleEndStats?.ids);
            result.gpuSharedMb = gpuMem.gpu_shared_mb;
            result.gpuDedicatedMb = gpuMem.gpu_dedicated_mb;
            result.runIndex = runIdx;
            try {
              ws.close();
            } catch {}
            cleanup();
            resolve(result);
          } else if (text.startsWith('BENCH_ERROR:')) {
            finished = true;
            clearTimeout(timeout);
            try {
              ws.close();
            } catch {}
            cleanup();
            reject(new Error(text));
          }
        }
      };

      ws.onerror = (err) => {
        if (!finished) {
          finished = true;
          clearTimeout(timeout);
          cleanup();
          reject(err);
        }
      };
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

async function main() {
  const server = await startServer();
  const port = server.address().port;
  console.log(`Serving ${distDir} on http://127.0.0.1:${port}`);

  const allResults = [];
  for (const count of COUNTS) {
    for (let r = 0; r < RUNS; r++) {
      console.log(`Running web count=${count} run=${r + 1}/${RUNS}...`);
      const res = await runOnce(port, count, r);
      console.log(
        `  renderer="${res.webglRenderer}" startup=${res.startupToFirstFrameMs}ms p50=${res.scrollIntervalP50Ms}ms p99=${res.scrollIntervalP99Ms}ms ctx=${res.contextsFinal.live}/${res.contextsFinal.totalCreated} lost=${res.contextsFinal.lost} mem=${res.processTreeWorkingSetMb}MB idle=${res.idleCpuPctSingleCore}% [${res.comparableNote}]`
      );
      allResults.push(res);
      if (res.softwareBackend) {
        server.close();
        console.error(`ABORT: Software renderer detected: ${res.webglRenderer}`);
        process.exit(2);
      }
    }
  }

  server.closeAllConnections?.();
  server.close();
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify({ timestamp: new Date().toISOString(), counts: COUNTS, runs: RUNS, results: allResults }, null, 2));
  console.log(`Saved results to ${OUT_PATH}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
