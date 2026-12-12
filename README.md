# 离线观星教学记录

核对虚构观测站、教室和教师的独立教学材料。所有记录只作离线演示，工具没有设备连接。

```sh
npm ci
npm test
npm run acceptance
npm run acceptance:notes
node dist/src/main.js --help
```

每个来源是一个由 log 包住的 UTF-8 文件。记录可以跨越任意读取边界。解析支持课程时段、天气窗口、独立观测、教师授权和审核、座位预订。坏片段留下真实字节范围，其余可解析记录按来源和业务身份归档。完整审核依次核对观测是否匹配课程及天气、审查所需证据和实际报名。

到达检查时点后，完整课程可以生成回执和按字节额度交付的学习材料，双方都可以依据真实原件复核。回执包含位置，另有仅含必要材料的教学转交包。

## 多语言注记教学包（pq-20261212-008-008）

同一笔观测 `moon` 同时携带中文注记和法语译注（后者含 `é è ç « »` 等多字节重音字符）。场景原件在 `examples/pq-20261212-008-008/`，由 `examples/notes-scenario.ts` 按规范指纹确定性生成（`npm run scenario:notes` 可重建）。台账在原有六类记录之外新增两种元素：

- `<annotation id observation language state version>文案</annotation>`：某笔观测的语言注记。`language` 必须在 `src/teaching/languages.ts` 登记表内（`zh`、`fr`、`es`、`de`…），`version` 必须等于该观测 `capture` 的规范指纹；未知语言、错误版本一律判为 `rejected`，不进组、不计数。
- `<review id target observer at outcome snapshot>复核稿文案</review>`：独立复核稿。只有 `outcome="accepted"` 且 `snapshot` 与注记规范指纹逐字一致时，注记才算“已独立审核”；复核稿在来源中的 `origin/ordinal/from/to` 由读取层按真实字节偏移记录，可用 `locateOrigin` 或报告中的 `reviewOrigin` 复核位置与文案。

办理命令（`CHUNK` 是读取块大小，1 即逐字节喂入，用来证明复核稿切成很多小块也等价）：

```sh
npm run build
node dist/src/main.js notes 1 moon \
  class-log=examples/pq-20261212-008-008/class-log.xml \
  field-log=examples/pq-20261212-008-008/field-log.xml \
  teacher-log=examples/pq-20261212-008-008/teacher-log.xml \
  notes-log=examples/pq-20261212-008-008/notes-log.xml
# 加一个输出目录即落盘 group-001.xml / group-001.html（已审核交付组）、
# pending-group-001.xml / pending-group-001.html（待确认译注的独立观看组，带警示标记）、
# plan.json（完整分类与原件位置）与 TODO.md（中文待办和字节台账）：
node dist/src/main.js notes 1 moon examples/pq-20261212-008-008/out \
  class-log=... field-log=... teacher-log=... notes-log=...
# 别名：annotations、pack-notes
```

规则与保证（实现见 `src/teaching/notes.ts`，测试见 `tests/notes.test.ts`，端到端校验见 `npm run acceptance:notes`）：

- **真实字节 512 KiB 单包上限**：`NOTE_PACKET_LIMIT_BYTES = limits.notePacket = 512 * 1024 = 524288`，按 `Buffer.byteLength(xml, "utf8")` 计量，不是 JS 字符数。每个文本组都是带完整 `<log>` 信封、可单独 `readLog` 回放且零故障的文档，并附同名 UTF-8 HTML 可直接浏览器观看。
- **差一字节的待办**：恰好 524288 字节放行；单元单独成组需要 524289 时产生 `packet-unit-too-large` 待办，给出 `limitBytes/requiredBytes/excessBytes`（本例 `excessBytes: 1`）和中文处置说明，写入 `TODO.md`。装组只在完整原子记录边界进行贪心分组，绝不截断记录、绝不从多字节字符或实体中间切开，因此不会重演“差一个字节交掉一半注记”。
- **已审核与待确认分离**：已审核组只含观测原件、通过独立复核的注记及其复核稿；法语 `anno-fr-moon` 因没有匹配的 accepted 复核稿进入 `pending` 与 `pending-translation-confirmation` 待办，不编入交付组；`anno-xx-moon`（未知语言）与 `anno-zh-stale`（错误版本）进入 `rejected`。
- **切分等价**：规划只依赖 NFC 归一、实体解码后的规范记录；同一批字节按任意块大小（1…131072）读取、在任意字节位置两态切分（含 UTF-8 多字节序列中间与 `&amp;`/`&#xE9;` 实体跨段），得到的分组 XML、字节数、摘要和分类完全一致。验收脚本对 `notes-log.xml` 的全部 1677 个切分点逐一比对解析结果。
