/**
 * PRL Server Plugin – Node.js HTTP Server.
 *
 * Endpoints:
 *   POST /export/mov    — mov 导出任务，含 inpointframe / outpointframe
 *   GET  /query         — 查看所有任务及状态
 *   GET  /query/:id     — 查看单个任务详情
 *   GET  /api/health
 *   GET  /api/status
 *   POST /api/export
 *   GET  /api/pending
 *   POST /api/dispatch-result
 *   POST /api/stop
 */
const os = require("os");
const http = require("http");
const path = require("path");
const fs = require("fs");
const url = require("url");
const LOG_FILE = path.join("D:/script/log", "server.log");

function log(...args) {
    const time = new Date().toISOString();

    const msg = `[${time}] ${args.map(v => {
        if (typeof v === "object") {
            return JSON.stringify(v, null, 2);
        }
        return String(v);
    }).join(" ")}\n`;

    fs.appendFileSync(LOG_FILE, msg, "utf-8");

    console.log(msg.trim());
  }
// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const PORT = parseInt(process.env.PRL_HTTP_PORT || "8234", 10);
const DATA_DIR = path.join(os.homedir(), "prl_server_data");
if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR);
}
const QUEUE_DIR = path.join(DATA_DIR, "queue");
const RESULT_DIR = path.join(DATA_DIR, "results");
// if (!fs.existsSync(QUEUE_DIR)) {
//     fs.mkdirSync(QUEUE_DIR);
// }
// if (!fs.existsSync(RESULT_DIR)) {
//     fs.mkdirSync(RESULT_DIR);
// }


// ---------------------------------------------------------------------------
// Job Queue (in-memory + file persistence)
// ---------------------------------------------------------------------------
const jobs = new Map();
let jobCounter = 0;

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function loadPersistedJobs() {
  ensureDir(QUEUE_DIR);
  const files = fs.readdirSync(QUEUE_DIR).filter(f => f.endsWith(".json"));
  for (const f of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(QUEUE_DIR, f), "utf-8"));
      jobs.set(data.id, data);
      if (data.counter && data.counter >= jobCounter) {
        jobCounter = data.counter + 1;
      }
    } catch (e) {
      console.error("  [load] skipping invalid job file: " + f);
    }
  }
  log("  Loaded %d persisted jobs", jobs.size);
}

function persistJob(job) {
  ensureDir(QUEUE_DIR);
  fs.writeFileSync(
    path.join(QUEUE_DIR, job.id + ".json"),
    JSON.stringify(job, null, 2),
    "utf-8"
  );
}

function removePersistedJob(jobId) {
  const fp = path.join(QUEUE_DIR, jobId + ".json");
  try { fs.unlinkSync(fp); } catch (e) { /* ignore */ }
}

function buildJobId() {
  return "job_" + Date.now() + "_" + String(++jobCounter).padStart(4, "0");
}

function createJob(fields) {
  const id = buildJobId();
  const job = {
    id,
    counter: jobCounter,
    type: fields.type || "standard",
    createdAt: new Date().toISOString(),
    status: "pending",
    notify: fields.notify,
    user: fields.user,
    projectPath: fields.projectPath || fields.projectname || "",
    outputPath: fields.outputPath || fields.outpath || "",
    eprPath: fields.eprPath || fields.eprpath || "",
    inpointframe: fields.inpointframe != null ? fields.inpointframe : null,
    outpointframe: fields.outpointframe != null ? fields.outpointframe : null,
    progress: null,
    result: null
  };
  jobs.set(id, job);
  persistJob(job);
  return job;
}

function getNextPendingJob() {
  for (const job of jobs.values()) {
    if (job.status === "pending") return job;
  }
  return null;
}

function markDispatched(jobId) {
  const job = jobs.get(jobId);
  if (!job) return false;
  job.status = "dispatched";
  job.dispatchedAt = new Date().toISOString();
  persistJob(job);
  return true;
}

function completeJob(jobId, result) {
  const job = jobs.get(jobId);
  if (!job) return false;

  // 如果 result 显式传了 status，优先使用；否则默认 success→completed / else→failed
  if (result && result.status) {
    job.status = result.status; // "encoding" / "completed" / "failed"
  } else {
    job.status = "completed";
  }
  job.completedAt = new Date().toISOString();
  job.result = result;
  persistJob(job);

  log(JSON.stringify(job));

  const notify_data = {
    'message': {
      'id': jobId,
      'message': '渲染已完成',
      'status': 'complete',
      'output': job.outputPath,
      'pname': job.projectPath,
      'datesub': job.createdAt,
    },
    'user': job.user
  }
  if(job.notify){
    postRequest('http://192.168.16.156:8213/send_simple_message', notify_data).catch(
      err => log("通知失败:", err)
    );
  }
  // Write result file
  ensureDir(RESULT_DIR);
  fs.writeFileSync(
    path.join(RESULT_DIR, jobId + ".json"),
    JSON.stringify(job, null, 2),
    "utf-8"
  );

  // 如果最终状态（非 encoding），从 pending 队列移除
  if (job.status !== "encoding") {
    removePersistedJob(jobId);
  }
  return true;

}

function getAllJobs(filterStatus) {
  const all = Array.from(jobs.values());
  if (filterStatus) {
    return all.filter(j => j.status === filterStatus);
  }
  return all;
}

function getJobById(id) {
  return jobs.get(id) || null;
}

// ---------------------------------------------------------------------------
// Background Progress Checker (for "encoding" jobs)
// ---------------------------------------------------------------------------
const CHECK_INTERVAL = 5000; // every 5s
const TIMEOUT_MS = 6 * 60 * 60 * 1000; // 6h max
const STABLE_THRESHOLD = 120000; // 2min of no size change → completed

function checkEncodingJobs() {
  const encodingJobs = getAllJobs("encoding");
  const now_ms = Date.now();

  for (const job of encodingJobs) {
    try {
      const outPath = job.outputPath;
      let fileInfo = null;
      try {
        const stat = fs.statSync(outPath);
        fileInfo = {
          exists: true,
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs
        };
      } catch (e) {
        fileInfo = { exists: false, sizeBytes: 0, mtimeMs: 0 };
      }

      // 更新进度信息
      job.progress = {
        fileExists: fileInfo.exists,
        fileSizeBytes: fileInfo.sizeBytes,
        lastChecked: new Date().toISOString()
      };

      // 超时判断
      const created = new Date(job.createdAt).getTime();
      if (now_ms - created > TIMEOUT_MS) {
        job.status = "failed";
        job.result = { status: "failed", message: "Timeout after 6 hours" };
        job.completedAt = new Date().toISOString();
        persistJob(job);
        log("[%s] Job timeout: %s", now(), job.id);
        continue;
      }

      if (fileInfo.exists) {
        // 记录大小变化
        if (job._lastSize === undefined) {
          job._lastSize = fileInfo.sizeBytes;
          job._lastSizeTime = now_ms;
          persistJob(job);
        } else if (fileInfo.sizeBytes !== job._lastSize) {
          // 文件仍在增长
          job._lastSize = fileInfo.sizeBytes;
          job._lastSizeTime = now_ms;
          persistJob(job);
        } else if (now_ms - job._lastSizeTime > STABLE_THRESHOLD && fileInfo.sizeBytes > 0) {
          // 文件大小稳定超过 2 分钟，认为完成
          job.status = "completed";
          job.result = { status: "success", message: "Export completed", fileSizeBytes: fileInfo.sizeBytes };
          job.completedAt = new Date().toISOString();
          persistJob(job);
          log("[%s] Job completed (file stable): %s size=%d", now(), job.id, fileInfo.sizeBytes);
        }
      }
    } catch (e) {
      console.error("[%s] Error checking job %s: %s", now(), job.id, e.message);
    }
  }
}

// Start background checker
setInterval(checkEncodingJobs, CHECK_INTERVAL);

// ---------------------------------------------------------------------------
// HTTP Helpers
// ---------------------------------------------------------------------------
function jsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", c => data += c);
    req.on("end", () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch (e) { reject(new Error("Invalid JSON: " + e.message)); }
    });
    req.on("error", reject);
  });
}
 
function postRequest(url, data)
{
  const u = new URL(url);
  const hostname = u.hostname;
  const port = u.port;
  const path = u.pathname;
  const r_data = JSON.stringify(data);
  const options = {
    hostname: hostname,
    port: port,
    path: path,
    method: "POST",
    headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(r_data)
    }
  };
  return new Promise(
    (resolve, reject)=> {
      const req = http.request(options, res => {
          let body = "";
          res.on("data", chunk => {
              body += chunk;
          });
          res.on("end", () => {
              resolve(body);
          });
      });
    
      req.on("error", err => {
          reject(err);
      });
      req.write(r_data);
      req.end();
    }
  )
}


function sendJson(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function now() {
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Request Router
// ---------------------------------------------------------------------------
async function route(req) {
  const uri = url.parse(req.url);
  const pathname = uri.pathname.replace(/\/+$/, "") || "/";
  const method = req.method;

  // CORS
  if (method === "OPTIONS") {
    return { code: 204, data: null };
  }

  // ---- GET /api/health ----
  if ((pathname === "/api/health" || pathname === "/health") && method === "GET") {
    return {
      code: 200,
      data: {
        status: "ok",
        server: "PRL Server (Node.js)",
        version: "1.0.0",
        port: PORT,
        uptime: process.uptime(),
        timestamp: now()
      }
    };
  }

  // ---- GET /api/status ----
  if ((pathname === "/api/status" || pathname === "/status") && method === "GET") {
    return {
      code: 200,
      data: {
        status: "ok",
        server: { running: true, port: PORT, uptime: process.uptime() },
        queue: {
          total: jobs.size,
          pending: getAllJobs("pending").length,
          dispatched: getAllJobs("dispatched").length,
          encoding: getAllJobs("encoding").length,
          completed: getAllJobs("completed").length,
          failed: getAllJobs("failed").length
        },
        timestamp: now()
      }
    };
  }

  // ---- POST /export/mov ----
  if ((pathname === "/export/mov" || pathname === "/api/export/mov") && method === "POST") {
    const body = await jsonBody(req);

    if (!body.projectname) {
      return { code: 400, data: { status: "error", message: "projectname is required" } };
    }
    if (!body.outpath) {
      return { code: 400, data: { status: "error", message: "outpath is required" } };
    }
    if (!body.user) {
      return { code: 400, data: { status: "error", message: "user is required" } };
    }

    const job = createJob({
      type: "mov",
      projectPath: body.projectname,
      outputPath: body.outpath,
      notify:body.notify || false,
      eprPath: body.eprpath || "",
      user: body.user,
      inpointframe: body.inpointframe != null ? body.inpointframe : null,
      outpointframe: body.outpointframe != null ? body.outpointframe : null
    });

    log("[%s] MOV job created: %s", now(), job.id);
    log("   project:      %s", job.projectPath);
    log("   output:       %s", job.outputPath);
    log("   epr:          %s", job.eprPath);
    log("   notify:       %s", job.notify);
    log("   inpointframe: %s", job.inpointframe);
    log("   outpointframe:%s", job.outpointframe);

    return {
      code: 200,
      data: {
        status: "success",
        message: "MOV export job queued",
        jobId: job.id,
        timestamp: now()
      }
    };
  }

  // ---- GET /query (all jobs) ----
  if ((pathname === "/query" || pathname === "/api/query") && method === "GET") {
    const query = uri.query || "";
    const params = {};
    query.split("&").forEach(p => {
      const [k, v] = p.split("=");
      if (k) params[decodeURIComponent(k)] = v ? decodeURIComponent(v) : "";
    });

    let resultList = getAllJobs();
    if (params.status) {
      resultList = resultList.filter(j => j.status === params.status);
    }
    if (params.type) {
      resultList = resultList.filter(j => j.type === params.type);
    }

    // Return summarized list (remove internal fields)
    const summary = resultList.map(j => ({
      id: j.id,
      type: j.type,
      status: j.status,
      projectPath: j.projectPath,
      outputPath: j.outputPath,
      eprPath: j.eprPath,
      inpointframe: j.inpointframe,
      outpointframe: j.outpointframe,
      createdAt: j.createdAt,
      dispatchedAt: j.dispatchedAt || null,
      completedAt: j.completedAt || null,
      progress: j.progress || null,
      result: j.result || null
    }));

    return {
      code: 200,
      data: {
        status: "ok",
        total: resultList.length,
        jobs: summary,
        timestamp: now()
      }
    };
  }

  // ---- GET /query/:id ----
  const queryIdMatch = pathname.match(/^\/query\/([^/]+)$/);
  if (queryIdMatch && method === "GET") {
    const job = getJobById(queryIdMatch[1]);
    if (!job) {
      return { code: 404, data: { status: "error", message: "Job not found: " + queryIdMatch[1] } };
    }
    return { code: 200, data: { status: "ok", job } };
  }

  // ---- POST /api/export (standard) ----
  if ((pathname === "/api/export" || pathname === "/export") && method === "POST") {
    const body = await jsonBody(req);
    if (!body.projectPath) {
      return { code: 400, data: { status: "error", message: "projectPath is required" } };
    }
    if (!body.outputPath) {
      return { code: 400, data: { status: "error", message: "outputPath is required" } };
    }

    const job = createJob({
      type: "standard",
      projectPath: body.projectPath,
      outputPath: body.outputPath,
      eprPath: body.eprPath || ""
    });

    log("[%s] Job created: %s", now(), job.id);
    return {
      code: 200,
      data: { status: "success", message: "Export job queued", jobId: job.id, timestamp: now() }
    };
  }

  // ---- GET /api/pending (CEP panel polling) ----
  if ((pathname === "/api/pending" || pathname === "/pending") && method === "GET") {
    const job = getNextPendingJob();
    if (!job) {
      return { code: 200, data: { status: "ok", job: null } };
    }
    markDispatched(job.id);
    log("[%s] Job dispatched: %s (type=%s)", now(), job.id, job.type);
    return {
      code: 200,
      data: {
        status: "ok",
        job: {
          id: job.id,
          type: job.type,
          projectPath: job.projectPath,
          outputPath: job.outputPath,
          eprPath: job.eprPath,
          inpointframe: job.inpointframe,
          outpointframe: job.outpointframe,
          createdAt: job.createdAt
        }
      }
    };
  }

  // ---- POST /api/dispatch-result ----
  if ((pathname === "/api/dispatch-result" || pathname === "/dispatch-result") && method === "POST") {
    const body = await jsonBody(req);
    if (!body.jobId) {
      return { code: 400, data: { status: "error", message: "jobId is required" } };
    }
    completeJob(body.jobId, body.result);
    log("[%s] Job result: %s (status=%s)", now(), body.jobId,
      body.result ? body.result.status : "unknown");
    return { code: 200, data: { status: "ok", message: "Result recorded" } };
  }

  // ---- POST /api/stop ----
  if ((pathname === "/api/stop" || pathname === "/stop") && method === "POST") {
    log("[%s] Shutdown requested", now());
    setImmediate(() => process.exit(0));
    return { code: 200, data: { status: "ok", message: "Server shutting down" } };
  }

  // ---- 404 ----
  return {
    code: 404,
    data: { status: "error", message: "Not found: " + method + " " + pathname }
  };
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
function start_server(port) {
  const server = http.createServer(async (req, res) => {
    try {
      const result = await route(req);
      if (result.code === 204) {
        res.writeHead(204);
        res.end();
      } else {
        sendJson(res, result.code, result.data);
      }
    } catch (err) {
      console.error("[%s] Unhandled error: %s", now(), err.message);
      sendJson(res, 500, { status: "error", message: err.message, stack: err.stack });
    }
  });
  
  // Cleanup old jobs hourly
  // setInterval(() => cleanOldJobs(24 * 60 * 60 * 1000), 60 * 60 * 1000);
  
  loadPersistedJobs();
  
  server.listen(port, "0.0.0.0", () => {
    log("================================================");
    log(" PRL Server (Node.js) v1.1.0");
    log(" Listening: http://0.0.0.0:%d", port);
    log(" Endpoints:");
    log("   POST /export/mov   — MOV export with in/out frames");
    log("   GET  /query        — Query all job statuses");
    log("   GET  /query/:id    — Query single job detail");
    log("   POST /api/export   — Standard export");
    log("   GET  /api/pending  — CEP panel polling");
    log("   POST /api/dispatch-result — Result callback");
    log("================================================");
  });
  
  process.on("SIGINT", () => {
    log("\n[%s] Shutting down...", now());
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    log("\n[%s] SIGTERM received", now());
    process.exit(0);
  });
}
