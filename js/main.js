/** ... existing header ... */
(function () {
  "use strict";

  // --- state ---
  var cs = window.CSI;
  var serverRunning = false;
  var currentPort = 8234;
  var logLimit = 200;
  var pollingInterval = null;
  var JOB_POLL_MS = 2000;

  // --- DOM refs ---
  var els = {};
  function cacheEls() {
    els.statusBadge    = document.getElementById("statusBadge");
    els.toggleBtn      = document.getElementById("toggleBtn");
    els.restartBtn     = document.getElementById("restartBtn");
    els.portInput      = document.getElementById("portInput");
    els.serverUrl      = document.getElementById("serverUrl");
    els.serverStatus   = document.getElementById("serverStatusText");
    els.projectPath    = document.getElementById("projectPath");
    els.outputPath     = document.getElementById("outputPath");
    els.eprPath        = document.getElementById("eprPath");
    els.exportBtn      = document.getElementById("exportBtn");
    els.clearLogBtn    = document.getElementById("clearLogBtn");
    els.logContainer   = document.getElementById("logContainer");
  }

  // --- logging ---
  function log(level, msg) {
    var ts = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    var entry = document.createElement("div");
    entry.className = "log-entry " + level;
    entry.textContent = "[" + ts + "] " + msg;
    els.logContainer.appendChild(entry);
    while (els.logContainer.children.length > logLimit) {
      els.logContainer.removeChild(els.logContainer.firstChild);
    }
    entry.scrollIntoView({ block: "end" });
  }

  // --- HTTP helpers to Node.js server ---
  function httpGet(path, timeout) {
    timeout = timeout || 3000;
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var url = "http://localhost:" + currentPort + path;
      xhr.timeout = timeout;
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(JSON.parse(xhr.responseText)); }
          catch (e) { resolve(xhr.responseText); }
        } else {
          reject(new Error("HTTP " + xhr.status + ": " + xhr.statusText));
        }
      };
      xhr.onerror = function () { reject(new Error("Connection refused")); };
      xhr.ontimeout = function () { reject(new Error("Timeout")); };
      xhr.open("GET", url, true);
      xhr.send();
    });
  }

  function httpPost(path, data, timeout) {
    timeout = timeout || 5000;
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var url = "http://localhost:" + currentPort + path;
      xhr.timeout = timeout;
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(JSON.parse(xhr.responseText)); }
          catch (e) { resolve(xhr.responseText); }
        } else {
          reject(new Error("HTTP " + xhr.status + ": " + xhr.statusText));
        }
      };
      xhr.onerror = function () { reject(new Error("Connection refused")); };
      xhr.ontimeout = function () { reject(new Error("Timeout")); };
      xhr.open("POST", url, true);
      xhr.setRequestHeader("Content-Type", "application/json");
      xhr.send(JSON.stringify(data || {}));
    });
  }

  // --- wait helper ---
  function delay(ms) {
    return new Promise(function (r) { setTimeout(r, ms); });
  }

  // --- evalScript wrapper ---
  function es(script) {
    return new Promise(function (resolve, reject) {
      cs.evalScript(script, function (result) {
        if (typeof result === "string" && result.indexOf("Error:") === 0) {
          reject(new Error(result));
        } else {
          resolve(result);
        }
      });
    });
  }

  // --- get extension base path ---
  function getExtensionPath() {
    try {
      return window.__adobe_cep__.getSystemPath("extension");
    } catch (e) {
      return "";
    }
  }

  // --- Node.js server interactions ---

  function checkServerHealth() {
    return httpGet("/api/health", 2000)
      .then(function () { return true; })
      .catch(function () { return false; });
  }

  /** POST /api/stop to kill the Node.js process (no timeout, it will close) */
  function stopNodeServer() {
    return httpPost("/api/stop", {}, 2000)
      .then(function () { return true; })
      .catch(function () { return true; }); // server closing = also success
  }

  /** Call ExtendScript to launch Node.js server in background */
  function launchNodeViaExtendScript(port) {
    var extPath = getExtensionPath();
    if (!extPath) {
      return Promise.reject(new Error("无法获取扩展路径"));
    }

    // Normalize path separators for cmd.exe
    var scriptPath = extPath.replace(/\\/g, "\\\\") + "\\\\server\\\\bridge.js";
    var script = "try { launchNodeServer(" + port + ", '" + scriptPath + "') } catch(e) { JSON.stringify({status:'error',message:e.toString()}) }";

    return es(script).then(function (raw) {
      try { return JSON.parse(raw); } catch (e) { return { status: "error", message: raw }; }
    }).then(function (result) {
      if (result.status === "ok") {
        log("info", "Node.js 服务已启动");
        return true;
      } else {
        throw new Error(result.message || "启动失败");
      }
    });
  }

  /** Poll health until server responds or timeout */
  function waitForServerReady(maxWaitMs) {
    var start = Date.now();
    function poll() {
      if (Date.now() - start > maxWaitMs) {
        return { ok: false };
      }
      return checkServerHealth().then(function (ok) {
        if (ok) return { ok: true };
        return delay(500).then(poll);
      });
    }
    return poll();
  }

  // --- fetch a pending job from Node.js ---
  function fetchPendingJob() {
    return httpGet("/api/pending", 2000)
      .then(function (data) {
        if (data && data.job) return data.job;
        return null;
      })
      .catch(function () { return null; });
  }

  function reportResult(jobId, result) {
    return httpPost("/api/dispatch-result", { jobId: jobId, result: result }, 3000)
      .catch(function (e) {
        log("error", "回传结果失败: " + e.message);
      });
  }

  // --- execute a single job via ExtendScript ---
  function executeJob(job) {
    log("info", "------ 开始处理导出任务: " + job.id + " ------");
    log("info", "  工程: " + job.projectPath);
    log("info", "  类型: " + job.type);
    log("info", "  入点: " + job.inpointframe);
    log("info", "  出点: " + job.outpointframe);
    log("info", "  输出: " + job.outputPath);
    if (job.eprPath) log("info", "  预设: " + job.eprPath);

    var script;
    var movPayload = JSON.stringify({
      projectname: job.projectPath,
      eprpath: job.eprPath || "",
      outpath: job.outputPath,
      inpointframe: job.inpointframe,
      outpointframe: job.outpointframe
    });

    script = "try { handleExportMovRequest('" + movPayload + "') } catch(e) { JSON.stringify({status:'error',message:e.toString()}) }";

    return es(script).then(raw => {
      var result;
      try { result = JSON.parse(raw); } catch (e) { result = { status: "error", message: raw }; }

      if (result.status === "success" || result.status === "encoding") {
        var label = result.status === "encoding" ? "已提交到编码队列" : "导出完成";
        log("success", label + ": " + ((result.data && result.data.sequenceName) || ""));
      } else {
        log("error", "导出失败: " + (result.message || raw));
      }

      return reportResult(job.id, result);
    }).catch(e => {
      log("error", "导出异常: " + e.message);
      return reportResult(job.id, { status: "error", message: e.message });
    });
  }

  // --- polling loop ---
  function pollJobs() {
    if (!serverRunning) return;
    fetchPendingJob().then(job => {
      if (job) executeJob(job);
    });
  }

  // --- UI update ---
  function updateUI(running) {
    serverRunning = running;
    var badge = serverRunning ? "running" : "stopped";
    var label = serverRunning ? "运行中" : "已停止";
    els.statusBadge.textContent = "服务 " + label;
    els.statusBadge.className = "badge " + badge;
    els.toggleBtn.textContent = serverRunning ? "停止服务" : "启动服务";
    els.toggleBtn.className = serverRunning ? "btn danger" : "btn primary";
    els.serverStatus.textContent = serverRunning ? "运行中" : "未启动";
    els.serverStatus.style.color = serverRunning ? "#4ec9b0" : "#999";
    els.portInput.disabled = serverRunning;
    els.exportBtn.disabled = !serverRunning;
    els.serverUrl.textContent = "http://localhost:" + currentPort;

    if (serverRunning) {
      log("info", "Node.js 服务已连接，端口: " + currentPort);
      startPolling();
    } else {
      stopPolling();
    }
  }

  function startPolling() {
    stopPolling();
    pollingInterval = setInterval(pollJobs, JOB_POLL_MS);
  }

  function stopPolling() {
    if (pollingInterval) {
      clearInterval(pollingInterval);
      pollingInterval = null;
    }
  }

  // --- action: 启动 / 停止服务 ---
  function doToggle() {
    if (serverRunning) {
      // ---- 停止 ----
      stopNodeServer().then(function () {
        stopPolling();
        serverRunning = false;
        updateUI(false);
        log("info", "Node.js 服务已停止");
        return delay(500);
      }).then(function () {
        return checkServerHealth();
      }).then(function (stillAlive) {
        if (stillAlive) {
          log("warn", "服务仍在运行，端口可能被占用");
        }
      });
    } else {
      // ---- 启动 ----
      var port = parseInt(els.portInput.value, 10);
      if (isNaN(port) || port < 1024 || port > 65535) {
        log("error", "端口号无效 (1024-65535)");
        return;
      }
      currentPort = port;

      log("info", "正在检查 Node.js 服务状态...");

      checkServerHealth().then(function (ok) {
        if (ok) {
          // Server already running (user started it manually)
          log("info", "检测到 Node.js 服务已在运行");
          updateUI(true);
        } else {
          // Auto-launch via ExtendScript
          log("info", "正在自动启动 Node.js 服务...");
          return launchNodeViaExtendScript(port).then(function () {
            log("info", "等待服务就绪...");
            return delay(1500);
          }).then(function () {
            return waitForServerReady(10000);
          }).then(function (result) {
            if (result.ok) {
              updateUI(true);
            } else {
              log("error", "Node.js 服务启动超时，请手动执行: node server\\bridge.js");
              updateUI(false);
            }
          });
        }
      }).catch(function (e) {
        log("error", "启动失败: " + e.message);
      });
    }
  }

  // --- action: 重启服务 ---
  function doRestart() {
    stopPolling();

    log("info", "------ 正在重启 Node.js 服务 ------");

    var port = currentPort;

    // Step 1: stop current server
    stopNodeServer().then(function () {
      log("info", "旧服务已停止");
      return delay(800);
    })
    // Step 2: launch new server
    .then(function () {
      log("info", "正在启动新服务...");
      return launchNodeViaExtendScript(port);
    })
    // Step 3: wait for ready
    .then(function () {
      log("info", "等待服务就绪...");
      return delay(1500);
    })
    .then(function () {
      return waitForServerReady(10000);
    })
    .then(function (result) {
      if (result.ok) {
        serverRunning = false; // force UI update
        updateUI(true);
        log("success", "服务重启完成");
      } else {
        log("error", "重启超时，请手动执行: node server\\bridge.js");
        updateUI(false);
      }
    })
    .catch(function (e) {
      log("error", "重启失败: " + e.message);
      updateUI(false);
    });
  }

  // --- action: 手动导出 ---
  function doExport() {
    var projectPath = els.projectPath.value.trim();
    var outputPath  = els.outputPath.value.trim();
    var eprPath     = els.eprPath.value.trim();

    if (!projectPath) { log("error", "请输入工程文件路径"); return; }
    if (!outputPath)  { log("error", "请输入输出路径"); return; }

    log("info", "手动导出 - 提交到 Node.js 服务...");
    log("info", "  工程: " + projectPath);
    if (eprPath) log("info", "  预设: " + eprPath);
    log("info", "  输出: " + outputPath);

    httpPost("/api/export", {
      projectPath: projectPath,
      outputPath: outputPath,
      eprPath: eprPath || ""
    }, 5000).then(function (data) {
      if (data && data.status === "success") {
        log("success", "已提交到导出队列, Job ID: " + (data.jobId || ""));
      } else {
        log("error", "提交失败: " + ((data && data.message) || JSON.stringify(data)));
      }
    }).catch(function (e) {
      log("error", "提交异常: " + e.message);
    });
  }

  function doClearLog() {
    els.logContainer.innerHTML = "";
  }

  // --- init ---
  function init() {
    cacheEls();
    log("info", "PRL Server 面板已加载 (Node.js 模式)");
    log("info", "应用: " + cs.getApplicationID());
    es('print("初始化PR服务")');

    els.toggleBtn.addEventListener("click", doToggle);
    els.restartBtn.addEventListener("click", doRestart);
    els.exportBtn.addEventListener("click", doExport);
    els.clearLogBtn.addEventListener("click", doClearLog);

    [els.projectPath, els.outputPath, els.eprPath].forEach(function (el) {
      el.addEventListener("keydown", function (e) {
        if (e.key === "Enter" && !els.exportBtn.disabled) doExport();
      });
    });

    // On load, check if Node.js server is already running
    checkServerHealth().then(function (ok) {
      if (ok) {
        updateUI(true);
      } else {
        updateUI(false);
        log("info", "Node.js 服务未运行，点击「启动服务」自动启动");
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

