# Utalk-Leaner

Utalk 学习工具，利用 AI 工具辅助英语学习。

## 安装（技能包）

三种装法，任选其一：

1. **拖进技能库**：把本仓库（含 `SKILL.md` 的那层）拷到
   `C:\Users\Administrator\.dsh\skill-manager\library\utalk-speaking-autorun\`
   然后在工作区里启用技能；
2. **zip 导入**：`skill_manager_import` 指向打包好的 `utalk-speaking-autorun.zip`；
3. **手动**：把 `SKILL.md` 放到工作区 `.dsh\skills\utalk-speaking-autorun\`。

装完后对 agent 说一句「把四级口语开口说跑完」即可。

## 用法

```bat
:: 本地控制台（无需安装，自动找 node）
start-console.bat
:: → http://127.0.0.1:8787
```

命令行直跑（在 `scripts\` 下）：

```bat
node autorun.mjs --groups u2g12 --force
node autorun.mjs --unit u3
node autorun.mjs --all
```

## 目录

| 路径 | 内容 |
|---|---|
| `SKILL.md` | 技能说明（给 agent 读） |
| `scripts\` | autorun / studio / server / tts_eval / sapi_tts / clio_eval / login / ai … |
| `extension\` | 浏览器悬浮面板（MV3） |
| `deploy\` | 一键部署脚本 |
| `reference\protocol.md` | 接口与评测协议要点 |

## 边界

只用于自己的账号与自己已选课程的学习辅助；成绩由平台语音评测服务真实打分。登录需要人工过一次验证码，cookie 约 7 天过期。

## License

MIT
