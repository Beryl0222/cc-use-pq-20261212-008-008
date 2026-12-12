# 多语言教学注记包待办

- 任务：multilingual-observation-notes/1
- 单包真实字节上限：**524288 B（512 KiB = 512 × 1024）**
- 观测：moon（月海 & 土星 🌙）
- 已审核文本组：1 个，合计 1000 B；已审核注记 1，待确认译注 1（独立待看组 1 个），排除的无效说明 2
- 可交付（deliverable）：是

## 待办清单（3）

1. **[pending-translation-confirmation]**（needs-confirmation）anno-fr-moon
   - 译注 anno-fr-moon（fr · French · Français）尚未经过独立确认：没有以该注记为目标的独立复核稿（<review target>）。它保留在待办中，但不会编入已审核教学文本组；请取得结论 accepted 且 snapshot 与注记规范指纹一致的独立复核稿后重新办理。
2. **[unknown-language]**（source-defect）anno-xx-moon
   - 注记 anno-xx-moon 使用未知语言标签 “xx”，不在教学语言登记表内；该说明不能充数，已排除出文本组与计数。请改用登记语言（如 zh、fr）或先在语言登记表中登记。
3. **[wrong-version]**（source-defect）anno-zh-stale
   - 注记 anno-zh-stale 的 version 与观测真实规范指纹不一致，属于错误版本说明，不能充数；已排除出文本组与计数。
   - 期望指纹 417f2bd76b8b5fcc0f5be1db0b858edbadfc0bf788c985738912ca88a6557afb
   - 实际版本 72a2dd769a8204571758e2cdb1fbe327412663c04b5c8aa290cb6b77a77df6b2

## 已审核交付组字节台账（group-*.xml）

| 组 | 字节 | 上限 | sha256 | 单元 |
| --- | ---: | ---: | --- | --- |
| 1 | 1000 | 524288 | `cb78d4b583611ca248db0d8a207b87cc174d830fa705a68ff4e3202912a67779` | moon, anno-zh-moon, review-zh-moon |

## 待确认译注独立组（pending-group-*.xml / .html，非交付内容）

| 组 | 字节 | 上限 | sha256 | 译注 |
| --- | ---: | ---: | --- | --- |
| 1 | 338 | 524288 | `af84e74d2bc6dbb84b5dfdc2408f78a235e788cd9814f3ddcf94b2d2fb965320` | anno-fr-moon |
