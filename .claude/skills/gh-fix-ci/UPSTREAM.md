# 上游来源与改动记录

- 上游仓库：<https://github.com/openai/skills>
- 上游路径：`skills/.curated/gh-fix-ci/`
- pin commit：`49f948faa9258a0c61caceaf225e179651397431`（2026-06-23）
- 许可证：Apache-2.0（原文见 [LICENSE.txt](LICENSE.txt)）
- 收录日期：2026-12-23

## 本仓改动

1. `SKILL.md` 改写为中文、约束型，并接入本仓门禁命令、workflow / 检查清单、审批与提交纪律、
   外部 check 的边界。
2. `scripts/inspect_pr_checks.py` 移植为 `scripts/inspect-pr-checks.ts`：Node 24 原生类型剥离、
   只用 `node:*` 标准库（本机没有 Python）。参数、输出字段与退出码语义保持一致
   （`--repo` / `--pr` / `--max-lines` / `--context` / `--json`；有失败时退出码 1）。
3. 未收录上游的 `agents/openai.yaml` 与 `assets/`：它们是 Codex UI 元数据与图标，对本仓功能无作用。
4. 上游的「implement only after explicit approval」改为「遵循当前会话的授权策略」，避免在
   不需要审批的会话里强制询问用户；其余安全边界（不 force-push、不绕过门禁）保留。

## 同步上游时

对比上游 `skills/.curated/gh-fix-ci/` 的 `SKILL.md` 与 `scripts/inspect_pr_checks.py`；
若上游字段名或回退逻辑变化，优先更新 TS 移植中的 `PRIMARY_FIELDS` / `FALLBACK_FIELDS`
与 `fetch*` 函数，再用真实 PR 与 mock 失败日志各验证一次。
