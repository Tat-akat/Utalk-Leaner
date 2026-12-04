# Utalk / Unipus 口语课 协议备忘

记录自 `pc-utalk-release-c03560de79d99a58c327.js` 逆向 + 实测（2026-12）。
宿主：`https://ucontent.unipus.cn`；课程 id（cid）：`course-v1:Unipus+sxcet4speaking+2017_09`（**原样拼 URL**）。

## 鉴权头（每个 API 都要）

```
X-CSRFTOKEN: <cookie csrftoken>
X-ANNOTATOR-AUTH-TOKEN: <localStorage jwtToke，客户端自签 HS256>
uni-client-ver: 12040
Content-type: application/json
Origin: https://ucontent.unipus.cn
Referer: https://ucontent.unipus.cn/_utalk_default/pc.html?cid=<classId>
Cookie: sessionid=…; csrftoken=…; ucontent=…; jwt=…; Y1vJ4IdorMglXdNk=…; SSOExpireTime=…; AFsyuFERGolRTTwfegrggT=…
```

缺头 → 401 `<a href="/course/api/v3/clio/unAuthenticated">Unauthorized</a>`。
响应头 `X-UNI-CAP-U` 出现 = 触发图形验证码（本次全程未遇到）。

## 关键接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/auth/api/user` | 用 `user_id`（=评测 userId）与 `ssoExpireTime` 验证 Cookie |
| GET | `/course/api/course_catalog/<cid>/default/` | 目录：`rt.toc[].children` → 课时(`url`=u1g1) → 组(`id`,`name`,`tab_type`,`base`,`summary`) |
| GET | `/course/api/pc/group/<cid>/<gid>/default/` | 页面结构（`pages[]`、`layouts`、`base`） |
| GET | `/course/api/pc/summary/<cid>/<gid>/default/` | `questionsList[]` 与 `indexMap[page][comp] = {offset,qid,rules[]}` |
| GET | `/course/api/v3/content/<cid>/<gid>/default/` | `content`(AES) + `k` |
| POST | `/course/api/v3/submit/<cid>/<gid>/` | 提交答案，返回加密内容（`eq` 组含正确答案） |
| GET | `/api/mobile/user_module/<cid>/<gid>/progress/v2/` | 组进度：`data.state{state,score,score_avg,score_pct,lastSubmit}` |
| POST | `/api/mobile/user_module/<cid>/<gid>{-review-version,-first-version}/` | 保存/引用 userstate |
| POST | `/api/mobile/user_group/<cid>/<gid>/progress/` | 纯内容组标记已学 |
| GET | `/course/api/v2/course_progress/<cid>/<unit>/<openId>/default/` | 课时级 `leafs[gid].state{pass,pass2,perm}` |
| GET | `/course/api/v3/clio/sig` | `{sig,timestamp}`，语音评测签名（约 5 分钟有效） |
| GET | `/course/api/v3/clio/rate` | `data:100` → 引擎必选 `clio`（Unipus 代理） |

## 解密

`content` 形如 `unipus.<hex>`：hex 解码 → AES-128-ECB，key = `utf8("1a2b3c4d"+k)`，**无 padding**（ZeroPadding），解完去掉尾部 `\0` → JSON。

## 语音评测（clio，走 Unipus 代理）

`wss://speech.unipus.cn/speech/proxy/wss`，连接后依次发：

```json
{"sdk":{"version":16777216,"source":4,"protocol":"websocket"},
 "app":{"applicationId":"162787294610001","sig":"<sig>","timestamp":"<ts>","userId":"<user_id>","alg":"sha1"}}
{"tokenId":"<uuid4>",
 "audio":{"audioType":"wav","channel":1,"sampleRate":"16000","sampleBytes":2},
 "request":{"apiName":"sent.score","transcript":"<要评测的文本>","userId":"<id>","sig":"<sig>"}}
```

随后不断发**二进制帧**：16 kHz 单声道 PCM16LE，每帧 640 字节（20 ms）。发完发文本帧 `{"stop":true}`。

`apiName`：`pred.score`（段落/0）/`sent.score`（句子/1）/`word.score`（2）/`sent.choice`（3）；客户端规则：type=1 但文本 >15 词 → 降为 0。

返回：`{code:0, finalResult:{uuid, url, result:{total, accuracy, completeness, fluency:{overall,speed,pause}, details:[{text,score,beginindex,endindex,word_details[]}], audio_time}}}`。
错误码：50003 麦克风未开启 / 53000 录音出错 / 50201 无法评测；`transcript` 为空串时服务端直接断连（表现为 `ws error`）。

## 提交体（v3/submit）

```json
{"enable_mistake":false,"version":"default","record_version":"<userstate.version>",
 "state":"<JSON.stringify(userstate)>",
 "specific_scores":[{"total":0.95,"accuracy":0.95,"fluency":0.88,"integrity":1}, null, …],
 "answers":{"0":{"isDone":true,"specific_scores":{…},"recordUrlArr":["…"],"recordDetail":{…},"version":"v2",
                "student_answer":{…},"isRight":true,"score":0.95,"pct":0.95,"signature":"","rule":"subjective_with_score"}}}
```

- `specific_scores[i]` 为每题 `answerList[i].specific_scores`，无则 `null`。
- `state` = `{version, __EXTEND_DATA__:{__SUMMARY__:{answerList:{}}}, <page>:{<comp>_0:{...}}}`
  - sentences: `<comp>_0["<i>"] = {recordUrl,score,recordId,smooth,completed,correctness,scoreDetails,type}`
  - presentation: `<comp>_0["0"] = 同上`
  - roleplay: `<comp>_0 = {"modeChoose-<gid>-<contents>":"script","curRole-<gid>-<contents>":"B"}`
  - questions: `<comp>_0 = {student_answers:["A","B","A"]}`
- 提交后必须按顺序做 4 次 user_module POST（review-version / `<gid>-<version>` / first-version / `<gid>`），否则组进度停在未通过。
- `eq`（选择题）组返回加密内容里的 `options`/`answers:["A"]` 即正确答案，可据此重提。

## 计分映射（服务端）

`subjective_with_score`：`score = specific_scores.total × questionsList[i].score`，`pct = specific_scores.total`；
`score_avg` = 各题 `score` 均值 ×100；`state.state=1` 为通过。
