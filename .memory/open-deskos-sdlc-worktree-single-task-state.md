---
name: "open-deskos-sdlc-worktree-single-task-state.md"
description: "pi-sdlc 以 worktree 根的 `.sdlc/state.json` 表示唯一活动任务（开始前要求不存在，归档后删除），`recordLifecycle` 用 `.sdlc-write-lock.json` 独占锁替换 `HANDOFF.md` 中唯一 lifecycle checkpoint，非权威全局 turn 事件在 `globalRecord` 缺失时静默跳过。"
type: project
---
`pi-packages/packages/sdlc/scripts/sdlc.py` 的 `execute()` 把活动任务状态放在 worktree 根的 `.sdlc/state.json`（`state_path = root / 'state.json'`），开始任务前要求该文件不存在，否则报出 `An active task exists; archive it before starting another`；归档分支在写出全局记录后执行 `state_path.unlink()`，归档复制的默认文档列表为 `TASK_DOCS = ['INTENT.md', 'SPEC.md', 'PLAN.md', 'HANDOFF.md']`（不含 `REVIEW.md`）。

`pi-packages/packages/sdlc/src/records.ts` 的 `recordLifecycle()` 先用 `createExclusiveJsonFile(cwd, ".sdlc-write-lock", …)` 取得 worktree 级独占锁，失败即抛 `SDLC recording is locked: …`；该处注释声明只序列化协作进程、陈旧锁必须人工检查而绝不自动接管。随后在锁内用 `checkpoint()` 替换 `HANDOFF.md` 中唯一的 `<!-- sdlc:lifecycle:start -->` / `<!-- sdlc:lifecycle:end -->` 块，标记数量或顺序异常时抛出 `HANDOFF.md has malformed lifecycle markers; preserve and rep…`，要求保留并修复原文件。

同一文件的 `appendGlobalTurnEvent()` 在 `.sdlc/state.json` 缺失、`globalRecord` 为空字符串或解析后路径不在 `SDLC_HOME` 之内时直接返回，其余异常被外层 `catch` 吞掉；该处注释说明全局事件遥测为非权威数据，不得破坏本地 `HANDOFF` 生命周期状态。

Why: 用户要求评估同一 worktree 中多个 agent 协作的 SDLC 设计，而上述已观测结构都按单个 worktree 持有单一状态文件、单一写入锁和单一生命周期 checkpoint。How to apply: 讨论或实现共享 worktree、多 agent 的 SDLC 流程时，以这些单文件、单锁、单 checkpoint 边界为前提；这些仅为源码观测，本次未运行并发验证。