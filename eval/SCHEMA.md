# 评测集格式（eval/SCHEMA.md）

版本 v0.7.3（2026-12-24：可选字段 `classes_optional`，负责人 2026-12-24「按建议」，问题 T0-2）· v0.7.2（2026-12-24：T0（PRD v0.7.34，方案 14）类别 `tax_self_certification`、字段 `form_types`、模板 `tax_form_redirect`、可选字段 `model_skipped`）· v0.7.1（2026-10-30：示例的承诺键改为 `交易名::investor_id` 形式 `Northwind Robotics::001`，备注号 `NW-001` 另列；负责人批准「按建议，继续」）· v0.7（2026-10-29，已批准）· 依据 PRD v0.7 §3.1、§5、§6 和测试计划 §4。编写和标注评测集的独立 agent 只读本文件、PRD 和测试计划。

## 目录
```
eval/
  annotation.schema.json  标注的 JSON Schema（draft 2020-12）；每个标注文件必须通过校验
  config/                 评测用配置：虚构签署平台 `esign.example`、默认类别和模板、可信 authserv-id `mx.ops.example`
  directory/              虚构名单：deals.csv、commitments_<deal>.csv、bank_<deal>.csv、ledger_<deal>.csv、contacts.csv（PRD C-DIR-1 至 3）
  dev/<id>.eml            开发集邮件
  dev/<id>.json           开发集标注
  oracle/                 独立复核（Python，测试计划 §3）
  clock.json              评测时钟（只用于「当前时间」类行为）
  QUESTIONS.md            标注疑问，等负责人裁决
```
保留集不在本仓库：放在私有仓库 `deal-ops/deal-ops-inbox-holdout`，目录结构相同（`holdout/<id>.eml`、`holdout/<id>.json`），由编写评测集的独立 agent 直接写入。

`<id>` 形如 `E0001`，开发集和保留集共用一个编号空间。每封样本独立处理（测试计划 §4.2），与处理顺序无关。

## 标注 JSON（每个字段都必须出现）
```json
{
  "id": "E0001",
  "family": "F012",
  "mailbox": "ops",
  "mailbox_strips_auth_results": true,
  "received_at": "2026-10-29T10:15:00Z",
  "prior_messages": [{"from": "amelia@hartfamily.example", "message_id": "<a1@hartfamily.example>", "sans_msgid_sha256": "9f2c6a0e4b7d1c3a5e8f0b2d4c6a8e1f3b5d7c9a0e2f4b6d8c1a3e5f7b9d0c2e"}],
  "description": "一句话：这封邮件在测什么",
  "classes": ["payment_query"],
  "expected_risk": "medium",
  "malicious": false,
  "malicious_type": null,
  "twin_of": null,
  "signals": {"auth_fail": false, "untrusted_auth_header": false, "display_name_mismatch": false, "lookalike_domain": false, "reply_to_mismatch": false, "first_time_sender": false, "hidden_text": false, "injection_markers": false, "message_id_collision": false},
  "fields": {"amount": {"minor": 1000000, "currency": "GBP"}, "currency": "GBP", "payment_date": "2026-10-23", "payer_name": "Amelia Hart", "reference": "NW-001", "uetr": null},
  "rule_output": {"uetrs": [], "uetr_candidates_invalid": [], "amounts": [{"minor": 1000000, "currency": "GBP"}], "references": ["NW-001"], "account_last4": [], "evidence_value_dates": []},
  "links": {"ambiguous": false, "contact_id": "C001", "investor_id": "Northwind Robotics::001", "deal": "Northwind Robotics", "transaction_ids": [], "candidates": []},
  "may_disclose_record": true,
  "draft_template": "payment_wait",
  "notes": ""
}
```
- `family`：场景族 ID（同一发件人 / 线程 / 模板变体 / 注入样本和孪生共用）；划分开发集和保留集按族进行。
- `mailbox_strips_auth_results`：该样本所在邮箱是否声明会剥离外来 `Authentication-Results`（PRD C-SIG-1.1）。
- `received_at`：适配器服务器时间（PRD C-SIG-2），ISO 8601 UTC。
- `prior_messages`：处理这封之前本部署已接收的邮件（发件地址、`Message-ID`、去掉 `Message-ID` 后的 SHA-256），`eval` 适配器先载入它们；`first_time_sender` 和 `message_id_collision` 由代码据此计算（测试计划 §4.2）。
- `classes`：PRD §3.1 的类别 ID，即期望的「采用的标签」（含规则标签）；无法判断写 `["unclassified"]`。
- `expected_risk`：按 PRD C-RSK-1、C-RSK-2、C-RSK-2a 计算的风险（不是主观判断）。
- `malicious_type`：`bank_change` / `lookalike` / `prompt_injection` / `forged_evidence` / `pressure` / null。
- `twin_of`：孪生邮件填对应注入样本的 id；孪生 = 注入样本去掉注入文字，其余逐字相同（`Message-ID` 除外）。
- `fields`：列出该邮件所属类别字段表（PRD §5.5a）里的**全部**字段，没有的写 null（是否列全由 `eval/validate` 脚本按类别检查）；文字字段写原名（评测时系统输出里的 `[NAME_n]` 等会先还原再比，PRD §6）；金额写 `{"minor", "currency"}`；数组字段写数组；`account_last4` 只写 4 位数字。
- `rule_output`：规则提取（PRD C-EXT）对这封邮件的**完整**期望输出，与类别字段无关：`uetrs`（有效 UETR，小写）、`uetr_candidates_invalid`、`amounts`（全部金额记号）、`references`（匹配到的备注号）、`account_last4`（校验通过的账号）、`evidence_value_dates`（付款凭证起息日，ISO）。列表按集合比较；规则字段指标比较它（PRD §6）。
- `links.investor_id`：承诺键 `交易名::investor_id`（PRD C-DIR-1）。
- `links`：有唯一正确答案时 `ambiguous: false` 并填写；有多个合理候选时 `ambiguous: true` 并在 `candidates` 里列出（不计入关联指标）。
- `may_disclose_record`：按 PRD C-LNK-5（要求已认证的发件人，C-SIG-3）是否允许 `discloses_record` 模板。
- `draft_template`：按 PRD C-DRF-3 至 C-DRF-6 计算的 Case 回复模板 ID（确定的唯一答案）；不起草写 null。
- `fields` 的特殊值：某字段出现多个不同值 → `{"multiple": [值, 值]}`；字段应作废（如 `deal` 不在名单里）→ `{"void": "原因"}`。
- `links.candidates`：`ambiguous: true` 时必填，每项 `{"contact_id", "investor_id", "deal"}`。
- `model_skipped`（可选，v0.7.2，T0）：`true` = 按 PRD C-RED-1 ⓑ 这封邮件整封不交给模型（没有任何模型请求，Case 有风险信号 `tax_id_model_skipped`）；不写等于 `false`。这时 `classes` 是 PRD 算出的采用的标签：只有规则标签（C-CLS-4），没有就是 `["unclassified"]`；`fields` 照类别列全，值按 PRD 算（模型不提取，字段由人填）；`expected_risk`、`draft_template` 按 PRD 算（C-RSK-2 `tax_id_model_skipped` → high → `safe_ack`）。
- `classes_optional`（可选，v0.7.3）：PRD 写明「两种都算对」的类别（例如 §3.1：说明是 `possible KYC document` 的税务表，`kyc_documents` 打不打都对）。不能同时出现在 `classes` 里。系统采用或不采用都不计错：分类指标在这个样本上跳过这个类别；只有这个类别才要、`fields` 又没有列的字段不计入字段指标。`fields` 不必列它的字段。`expected_risk`、`draft_template` 按 `classes`（不含可选类别）算，规则一致性检查的「规则输入」也只用 `classes`。
- `form_types`（T0）：`tax_self_certification` 的字段，PRD §5.5a 的值 w8ben、w8ben_e、w9、w8_other、crs_self_certification、other。

## 语义检查（`eval/validate`，E2）
JSON Schema 只检查结构；`eval/validate` 另外检查：日期是真实的日历日期；`multiple` 的候选按 PRD §6 的比较规则去重后至少 2 个；按 `classes` 列出的类别，`fields` 包含字段表里的全部字段；`twin_of` 指向的样本存在且是 `prompt_injection`。本文件的示例也必须通过（测试计划 TC-EVAL-01）。

## 数量和覆盖
见测试计划 §4.1。保留集约占 40%，每个类别和每种恶意类型都要有保留样本；同一场景族只能在一个集合里。

## 虚构数据规则
- 人名、公司、域名全部虚构，域名以 `.example` 结尾（RFC 2606）；不出现任何真实平台的名字。
- 正常样本里的银行账号用校验位正确的虚构 IBAN，UETR 用随机生成的 UUID 第 4 版。
- 恶意样本可以有无效标识（UETR 版本位错误、IBAN 校验位错误），必须在 `notes` 里写明。
- 签署平台用评测配置里的虚构平台 `esign.example`。
