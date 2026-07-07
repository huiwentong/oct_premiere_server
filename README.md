# PRL Server Plugin

基于 **Adobe CEP** 开发的 Premiere Pro **服务端插件**，常驻运行，接收 HTTP 请求，自动定位工程文件、输出路径和 EPR 预设，实现视频导出自动化。

---

## 架构

```
┌─────────────────────────────────────────────────────┐
│                   外部系统 / 客户端                     │
│    (curl, Python, Node.js, 自动化脚本, 其它服务)        │
└──────────────┬──────────────────────────────────────┘
               │  HTTP POST /api/export
               │  { projectPath, outputPath, eprPath }
               ▼
┌─────────────────────────────────────────────────────┐
│          Node.js Bridge Server (可选, 推荐)            │
│         监听 :8234，写入文件队列                        │
└──────────────┬──────────────────────────────────────┘
               │  file-based job queue
               ▼
┌─────────────────────────────────────────────────────┐
│           CEP Panel (JS) — 主控制器                   │
│   轮询队列 / evalScript → ExtendScript               │
└──────────────┬──────────────────────────────────────┘
               │  evalScript bridge
               ▼
┌─────────────────────────────────────────────────────┐
│       ExtendScript (host.jsx) — 核心引擎              │
│  ┌──────────┐  ┌────────────┐  ┌─────────────────┐  │
│  │TCP Server│→│请求路由器  │→│Premiere API操作│  │
│  │ :8234    │  │           │  │ · 打开工程文件  │  │
│  │          │  │           │  │ · 导入EPR预设   │  │
│  │          │  │           │  │ · 设置输出路径  │  │
│  │          │  │           │  │ · 队列导出渲染  │  │
│  └──────────┘  └────────────┘  └─────────────────┘  │
└─────────────────────────────────────────────────────┘
```

### 两种运行模式

| 模式 | 说明 | 优点 | 缺点 |
|------|------|------|------|
| **内嵌模式** (默认) | ExtendScript 直接创建 TCP Server | 零依赖，插件自动启动 | 高并发下 Socket 可能不稳定 |
| **桥接模式** (推荐) | Node.js HTTP Server + 文件队列 | 稳定可靠，支持高并发 | 需 Node.js 环境 |

---

## 安装

### 前置条件

- Adobe Premiere Pro CC 2020 (v14.0) 或更高版本
- Windows 10/11
- （桥接模式）Node.js 14+

### 快速安装

```powershell
# 以管理员身份运行 PowerShell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\install.ps1
```

安装脚本会自动：

1. 将插件复制到 `%APPDATA%\Adobe\CEP\extensions\`
2. 配置 CEP 允许加载未签名扩展
3. 创建 Premiere 调试标记文件
4. 重启 Premiere Pro 后生效

### 手动安装

```powershell
# 1. 复制插件到 CEP 扩展目录
Copy-Item -Path .\* -Destination "$env:APPDATA\Adobe\CEP\extensions\com.prl.server.plugin" -Recurse -Force

# 2. 配置 CEP 允许未签名扩展
# 编辑 %APPDATA%\Adobe\CEP\CEPPrefs.json，确保包含：
# { "PlayerDebugMode": 1 }

# 3. 针对 Premiere 启用调试
# 在 %APPDATA%\Adobe\Premiere Pro\22.0\ 下创建 debug.txt
```

### 加载插件

1. 重启 **Adobe Premiere Pro**
2. 菜单栏 → **窗口** → **扩展** → **PRL Server**
3. 面板打开后，服务自动启动（默认端口 `8234`）
4. 面板右上角状态指示器显示 "**服务 运行中**"

---

## API 文档

### `GET /api/health`

健康检查。

```bash
curl http://localhost:8234/api/health
```

**响应：**
```json
{
  "status": "ok",
  "server": "PRL Server Plugin",
  "version": "1.0.0",
  "port": 8234,
  "timestamp": "2026-07-07T02:30:00.000Z"
}
```

### `GET /api/status`

查询服务器和当前工程状态。

```bash
curl http://localhost:8234/api/status
```

**响应：**
```json
{
  "status": "ok",
  "server": { "running": true, "port": 8234 },
  "project": {
    "name": "my_project.prproj",
    "path": "C:\\Projects\\my_project.prproj",
    "isDirty": false,
    "hasSequence": true
  },
  "timestamp": "2026-07-07T02:30:00.000Z"
}
```

### `POST /api/export` (核心)

触发视频导出。

```bash
curl -X POST http://localhost:8234/api/export \
  -H "Content-Type: application/json" \
  -d '{
    "projectPath": "C:\\Projects\\my_video.prproj",
    "outputPath": "C:\\Output\\final_video.mp4",
    "eprPath": "C:\\Presets\\h264_high_quality.epr"
  }'
```

**请求参数：**

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `projectPath` | string | 是 | Premiere 工程文件完整路径 (`.prproj`) |
| `outputPath`  | string | 是 | 输出视频文件完整路径 |
| `eprPath`     | string | 否 | Adobe Media Encoder 导出预设文件 (`.epr`) |

**响应（成功）：**
```json
{
  "status": "success",
  "message": "Encode queued to AME",
  "data": {
    "projectPath": "C:\\Projects\\my_video.prproj",
    "outputPath": "C:\\Output\\final_video.mp4",
    "sequenceName": "Sequence 01"
  }
}
```

**响应（失败）：**
```json
{
  "status": "error",
  "message": "Project file not found: C:\\Projects\\missing.prproj"
}
```

### `POST /api/stop`

停止服务。

```bash
curl -X POST http://localhost:8234/api/stop
```

---

## 桥接模式 (Node.js Server)

对于生产环境，推荐使用独立的 Node.js HTTP Server，更加稳定可靠。

```powershell
cd server
npm start
```

Node.js 服务器会将收到的导出请求写入 JSON 文件队列，CEP 面板轮询队列并逐个处理。如需修改端口：

```powershell
$env:PRL_HTTP_PORT=8234; npm start
```

---

## 工程结构

```
prl_server/
├── CSXS/
│   └── manifest.xml          # CEP 扩展清单
├── js/
│   ├── main.js               # CEP 面板主逻辑
│   └── CSInterface.js        # CEP JS<->ExtendScript 桥接
├── jsx/
│   └── host.jsx              # ExtendScript 核心引擎 (TCP Server + 导出)
├── css/
│   └── style.css             # 面板样式
├── server/
│   ├── bridge.js             # Node.js 桥接服务器
│   └── package.json          # npm 配置
├── icons/
│   ├── icon.png              # 扩展图标
│   ├── icon-dark.png         # 暗色图标
│   └── icon.svg              # SVG 源文件
├── index.html                # CEP 面板 HTML
├── install.ps1               # 安装脚本
└── README.md                 # 本文件
```

---

## 开发

### 调试 CEP 扩展

1. 打开 Chrome 浏览器，访问 `chrome://inspect`
2. 点击 **"Open dedicated DevTools for Node"**
3. 在 CEP 面板中右键 → **Inspect** 打开开发者工具

### 查看 ExtendScript 日志

```powershell
# 在 CEP 面板中查看 "日志" 区域
# 或在 ExtendScript Toolkit 中连接 Premiere
```

### 修改端口

在 CEP 面板的 **端口** 输入框中修改（需停止服务后修改），或设置环境变量：

```powershell
$env:PRL_HTTP_PORT=9000
```

---

## 常见问题

**Q: 插件面板无法打开？**
A: 确保已启用 CEP 扩展调试模式，检查 `CEPPrefs.json` 中 `PlayerDebugMode` 为 `1`。

**Q: 端口被占用？**
A: 修改为其他端口（如 9000）。可用 `netstat -ano | findstr :8234` 检查端口占用。

**Q: 导出失败 "File not found"？**
A: 确认路径使用双反斜杠 `\\` 或正斜杠 `/`，且 Premiere Pro 有权限访问该路径。

**Q: Socket 不稳定？**
A: 改用桥接模式（启动 `server/bridge.js` 的 Node.js 服务）。

---

## 技术栈

- **Adobe CEP** — 扩展平台
- **ExtendScript** — ECMAScript 3，Premiere Pro 脚本 API
- **Socket** — ExtendScript 内置 TCP Socket
- **Node.js** — 可选桥接服务器
- **Adobe Premiere Pro ExtendScript API** — `app.openDocument()`, `app.importExportPreset()`, `app.encoder.encodeSequence()`
