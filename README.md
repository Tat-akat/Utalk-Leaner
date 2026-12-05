# Utalk-Leaner

Utalk 学习工具，利用 AI 工具辅助英语学习。

把 Utalk / 优学院视听实训平台的口语课自动跑完的 **Agent 技能包 + 可直接运行的脚本**。
`SKILL.md` 是给 AI 助手读的执行手册；`scripts\` 里的脚本人也能直接跑。

配套的桌面软件与浏览器插件在同作者的另一个仓库：[AutoUtalk](https://github.com/Tat-akat/AutoUtalk)（Rust 单文件 exe + 一键部署包，带界面、多账号、历史表格）。

## 安装（技能包）

三种装法，任选其一：

1. **拖进技能库**：把本仓库（含 `SKILL.md` 的那一层）拷到
   `C:\Users\Administrator\.dsh\skill-manager\library\utalk-speaking-autorun\`，
   然后在工作区里启用技能；
2. **zip 导入**：`skill_manager_import` 指向打包好的 `utalk-speaking-autorun.zip`
   （Release 里有，含最新 `SKILL.md`）；
3. **手动**：把 `SKILL.md` 放到工作区 `.dsh\skills\utalk-speaking-autorun\`。

装完对 agent 说一句「把这门口语课跑完」即可。

## 目录

```
Utalk-Leaner\
  SKILL.md                 # 技能说明（Agent 读；含执行前置、协议要点、参数表、踩坑）
  README.md                # 本文件（人读）
  LICENSE                  # MIT
  start-console.bat        # 启动本地控制台（ASCII 名，避免编码问题）
  启动控制台.bat            # 同上，中文名
  scripts\
    server.mjs             # 本地控制台（零依赖 node:http，默认 8787）
    studio.mjs             # 多环境版控制台（自带登录/环境管理/历史表）
    autorun.mjs            # 主流程：解析目录 → 合成语音 → clio 评测 → 提交 → 打标记
    tts_eval.mjs           # TTS 合成 + 16k PCM 转换 + 推流评测（含缓存、低分重试）
    tts_provider.mjs       # 语音后端抽象（sapi / mimo / openai / custom，含克隆音色）
    sapi_tts.mjs           # Windows 内置语音（SAPI）封装
    clio_eval.mjs          # Unipus 语音评测 WebSocket 客户端
    utalk_api.mjs          # API 客户端（cookie、CSRF、AES 解密）
    ai.mjs                 # AI 兜底：陈述题/双人互动生成答案
    login.mjs              # 用浏览器 CDP 抓登录 cookie（一次性）
    verify.mjs             # 核对整门课是否全部通过
    bsearch.mjs            # 在压缩 bundle 里按正则看上下文
    log_summary.mjs        # 读 PowerShell 重定向日志（UTF-16LE 兼容）
    test_extension.mjs     # 验浏览器插件是否注入成功
    ai.example.json        # AI 配置模板（复制成 ai.json 再填 key）
    tts.example.json       # 语音配置模板（含 voiceclone 示例）
    mcq_answers.json       # 选择题答案缓存（首次提交后由服务端回传纠正）
  extension\               # MV3 浏览器悬浮面板（遥控器，配合控制台）
  reference\protocol.md    # 接口/协议逆向笔记
  deploy\                  # 一键部署（Windows，自动准备 node + 浏览器 + 快捷方式）
```

## 快速开始

1. 需要 Node ≥ 22（用 AutoUtalk 的免安装包则自带 `runtime\node.exe`）。
2. 先登录，拿到 cookies：

   ```
   node scripts\login.mjs --wait 300
   ```

   弹出浏览器 → 登录 Utalk → 脚本自动抓 cookie 写成 `cookies.json`。
   （或在 Studio 里点「打开内置浏览器」登录后点「已登录，抓取登录态」。）

3. 跑一门课：

   ```
   node scripts\autorun.mjs --list                 # 看这门课有哪些任务组
   node scripts\autorun.mjs --unit u3              # 跑第三章
   node scripts\autorun.mjs                        # 全部未完成 + 标记纯内容课时
   node scripts\verify.mjs                         # 核对：not done 应为 0
   ```

4. 想要界面：双击 `start-console.bat` → http://127.0.0.1:8787
   （`cookies.json`、`catalog.json`、`mcq_answers.json` 放在 `scripts\` 同目录，
   或设置 `UTALK_HOME` 指向某个账号目录）

## 常用参数

| 参数 | 作用 |
|---|---|
| `--groups u2g12,u6g46` | 只跑指定任务组 |
| `--unit u3` | 跑整章 |
| `--force` | 已通过的组也重做 |
| `--dry` | 只打印计划，不合成不提交 |
| `--no-submit` | 合成+评测但不提交 |
| `--pure-only` / `--no-pure` | 只标记纯内容课时 / 跳过它们 |
| `--tts sapi\|mimo\|openai\|custom` | 语音后端（默认 Windows SAPI） |
| `--tts-clone <音频>` | 克隆音色样本（自动切 `mimo-v2.5-tts-voiceclone`） |
| `--voice "Microsoft Zira Desktop"` | SAPI 语音名（英文题必须英文音色） |
| `--min-score 85` | 低于该分自动换语速重试 |
| `--no-ai` / `--ai-model` / `--ai-base` | AI 兜底开关与模型 |

## 题型与作答策略

| 题型 | 怎么做 |
|---|---|
| 短文/句子朗读 | 原样朗读，**不调 AI** |
| 个人陈述 | 有题干 → AI 生成 90–120 词；只有图片 → 用该组自带范文 |
| 双人互动 | 只念自己那半边；配了 AI 就按对话逐轮生成 8–25 词 |
| 选择题 | 提交后服务端回传标准答案，脚本自动纠正重提 |
| 选词填空（`bankedcloze`） | 平台不回传答案，需自己写进 `mcq_answers.json`，缺答案整组跳过并报 `needs-answer` |

## AI 兜底

只有「需要自己组织答案」的题才调模型：

- 个人陈述 → 用题干/图片对应的范文当参考，生成 90–120 词
- 双人互动 → 按已有对话逐轮生成 8–25 词
- 朗读题（短文、台词原文）→ **永远直读原文**，不花 token

配置任选其一：

```
scripts\ai.json                            # {"base":"https://api.openai.com/v1","model":"gpt-4o-mini","key":"sk-..."}
AUTOUTALK_AI_BASE / _AI_KEY / _AI_MODEL    # 环境变量
```

`base` 要带版本段（如 `/v1`、`/compatible-mode/v1`），程序只补 `/chat/completions`。

## 语音合成（可换后端 / 可克隆音色）

| provider | 说明 | 关键字段 |
|---|---|---|
| `sapi`（默认） | Windows 内置语音，离线、零密钥 | `sapi.voice`、`sapi.rate` |
| `mimo` | 小米 MiMo TTS | `mimo.base/model/voice/style/key` |
| `openai` | 任何 OpenAI 兼容 `/audio/speech` | `openai.base/model/voice/format/key` |
| `custom` | 自建 HTTP 接口 | `custom.url/method/headers/audioPath` |

克隆音色（MiMo）：

```
node scripts\tts_test.mjs "Hello, this is a cloned voice." mimo C:\samples\me.wav out.wav
node scripts\autorun.mjs --tts mimo --tts-clone C:\samples\me.wav
```

- 样本 10–30 秒干净人声，mp3/wav，≤10 MB
- 给了样本会自动切到 `mimo-v2.5-tts-voiceclone`（用预置音色模型发 data URI 会 400 `Unknown voice`）
- 缓存键含样本指纹，换样本不会误用旧音频

## 多账号

`UTALK_HOME` 指向某个账号目录，`cookies.json` / `results/` / `tts/` / `ai.json` 全部落在那里：

```
set UTALK_HOME=C:\path\to\envs\账号A
node scripts\autorun.mjs
```

各环境互不影响，可并行；同一账号请串行，避免触发限流（平台会回 600001/600002）。

## 边界

- 登录要人工过一次（滑块验证码），cookie 约 7 天过期
- 视频课时只标记已学，不解析视频内容
- 分数是平台语音评测真实算出来的，脚本不写分、不改判分
- 选词填空缺答案就跳过，不会瞎填
- 仅 Windows（SAPI + 浏览器 CDP）

## License

MIT，见 [LICENSE](LICENSE)。

---

技能说明的 `revision` 见 `SKILL.md` frontmatter（当前 `2026-12-05.2`）。
