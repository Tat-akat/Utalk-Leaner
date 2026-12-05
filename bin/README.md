# bin\ —— 可选的外部程序

把 `ffmpeg.exe` 放这里，语音题就不用依赖 PATH：

- 解析顺序：`UTALK_FFMPEG` → `FFMPEG` → `bin\ffmpeg.exe` → `PATH` 里的 `ffmpeg`
- ffmpeg 只负责把 TTS 生成的 wav 转成 clio 要求的 16 kHz / 单声道 / 16-bit PCM
- 没有 ffmpeg 时：选择题、选词填空、纯内容课时照常；所有口语题会在转码处报错并提示怎么修

下载：https://www.gyan.dev/ffmpeg/builds/ （essentials 版即可，只取 `bin\ffmpeg.exe`）