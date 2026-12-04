# 方案 A：一键控制台 + 浏览器插件

> 目标：任何一台 Windows 电脑，解压后双击一个 bat，起到本地控制台，再用浏览器插件遥控。改动最小、最容易排错。

## 目录

```
utalk\
  autorun.mjs  tts_eval.mjs  sapi_tts.mjs  clio_eval.mjs  utalk_api.mjs  verify.mjs
  server.mjs                  本地控制台（零依赖 node:http，127.0.0.1:8787）
  login.mjs                   起浏览器 → 抓 cookie → 写 cookies.json
  extension\                  浏览器插件（MV3）
    manifest.json  panel.js
  部署\
    deploy.ps1                部署脚本
    一键部署.bat               ← 双击这个
    打开Utalk(带插件).bat      部署后生成
  cookies.json                登录态（约 7 天过期）
  mcq_answers.json            选择题答案缓存（服务端回传的真值）
  envs\<环境名>\              多账号隔离：各自 cookies/results/history
```

## 三步

1. **双击 `部署\一键部署.bat`**

   它依次做：
   - 找 Node：`runtime\node.exe` → PATH 里的 `node` → 都没有就下载 v24.21.0 解压到 `runtime\`
   - 检查 `cookies.json`：缺失或 `SSOExpireTime` 快到期就自动跑 `login.mjs --wait 300`
     （弹出 Edge，你手动登录一次，脚本抓完 cookie 自动关窗）
   - `Start-Process node server.mjs 8787`，轮询 `/api/health` 直到就绪
   - 生成 `打开Utalk(带插件).bat`，并打印插件手动安装路径

2. **登录**（如果上一步没自动弹窗）

   ```powershell
   node login.mjs --wait 300
   ```

   只支持"人工过验证码、脚本抓 cookie"，不做验证码识别。

3. **装插件**

   - Edge：地址栏 `edge://extensions` → 打开「开发人员模式」→「加载解压缩的扩展」→ 选 `utalk\extension`
   - 或者直接双击 `打开Utalk(带插件).bat`（免安装，临时加载）

## 用法

打开任意 `ucontent.unipus.cn/_utalk_default/pc.html?cid=...` 课时页，右下角出现悬浮面板：

| 按钮 | 行为 |
|---|---|
| 跑当前组 | 从 URL 认出 `gid`，只做这一组，跑完自动刷新页面 |
| 跑当前章 | 认 `unit`，把该章未完成的组串行跑完 |
| 全部未完成 | 整门课（含纯文字/视频课时标记）一次跑完 |
| 停止 | kill 当前子进程 |
| 状态灯 | 绿=控制台在线；橙=正在跑 |

面板是遥控器，真正的活在 node 里：SAPI 合成 → 16 kHz PCM 推流 clio 评测 → `v3/submit` 提交 → 纯内容组标记 `pass`。

## 多账号（同一台机器）

方案 A 的多账号是"手工程度较低"的隔离：

```powershell
# 账号 A 的目录
utalk\envs\A\cookies.json          # 从主目录复制，或 UTALK_HOME 指过去后跑 login.mjs
utalk\envs\A\mcq_answers.json

$env:UTALK_HOME="C:\path\to\utalk\envs\A"
node utalk\autorun.mjs --unit u3 --force
```

所有产物（`results\`、`run_report.json`、`catalog.json`）都落在 `UTALK_HOME` 里，两份互不覆盖。控制台 `server.mjs` 只服务主目录，多账号建议直接用方案 B，或者开两个端口跑两个 `server.mjs`（各带 `UTALK_HOME`）。

## 常见问题

| 现象 | 处理 |
|---|---|
| 全部组 401 / `code:6 没有权限` | cookie 过期 → 重新 `node login.mjs` |
| 面板显示"本地控制台未启动" | `server.mjs` 没起，或端口不是 8787 |
| 面板不出现 | headless 不加载扩展；必须用 headed 浏览器，且页面是 `ucontent.unipus.cn` |
| `ws error` / 立刻断连 | 该题送进去的 transcript 为空（题干只有图片时用 `analysis` 兜底，已在 autorun 里做） |
| 分数低（<85） | 自动换 `rate=-2` 重试三档语音速度，取最高；仍低多半是句子太长被切成 `pred.score` |
| 端口被占 | `node server.mjs 8788`，插件里改 `API` 常量或 `localStorage.utalkApi` |
| 中文乱码 / 脚本报引号错 | .ps1 必须带 UTF-8 BOM（`[Text.UTF8Encoding]::new($true)`），PowerShell 5.1 按 ANSI 解析无 BOM 文件 |

## 依赖

- Windows 10/11、Windows PowerShell 5.1（系统自带）
- Node ≥ 18（部署脚本会自己装）
- ffmpeg：默认 `C:\Users\Administrator\Tools\shotcut\ffmpeg.exe`，换机器改 `tts_eval.mjs` 顶部 `FFMPEG`
- 系统语音：`Microsoft Zira Desktop`（en-US 女声，Win10/11 自带）；用 `node sapi_tts.mjs --list` 看本机有哪些
