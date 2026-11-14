# Intent: 评估同一 worktree 中多个 agent 的 SDLC 协作
Author: Not provided. Status: draft.

## Problem
用户希望多个 agent 可以在同一个 worktree 工作，同时保留准确的任务意图、进度与历史。共享一份当前任务状态和生命周期检查点可能把不同 agent 的任务混在一起。

## Proposed outcome
提出支持同任务协作和不同任务并行的组织设计。INTENT.md、SPEC.md、PLAN.md、HANDOFF.md 留在 worktree，用于引导当前构建；~/.sdlc/ 按项目和任务保留完整产物及历史。设计需明确 session 与任务的绑定、共享文档的写入归属、并发源码修改边界、验证证据版本与任务接续规则。

## Affected users and systems
同一项目、同一 worktree 内的多个 agent 与各自 session，以及 Pi/Codex SDLC 适配器、共享文档和全局任务记录。

## Constraints
本次评估设计，不修改插件实现。保留用户要求的四个 worktree 文档。方法继续由版本化插件或 skill 发布，REVIEW.md 仍是政策，全局事件仅记录元数据与来源引用。完整聊天保留在各 agent 的原始会话中。

## Open questions
任务级状态、文档发布权与源码范围协调仍需实现验证。本次不授予实施、提交或发布权限。

<!-- intent:event:471631d9eee3d0266db317a30f0763baacf6d23ce624d866fbb88a4ac779c304 -->
<details>
<summary>User request 5c7b292827a7a4a1 — 2026-11-09T02:47:12.006Z</summary>

> 部署到win

</details>

<!-- intent:event:6eff55774f9d857dd37698f526af9460900050e8f2da56f39af97c18a8224fbb -->
<details>
<summary>User request 3d39df87cc93d7f1 — 2026-11-09T05:43:37.244Z</summary>

> run dry，如何避免分支的项目合并到main之后，分支的功能被覆盖？sdlc 插件是否能够解决

</details>

<!-- intent:event:5e241f2665e9cf4e4edc2be64caa0ce3b8258228f28f4fd9a888285bca0da898 -->
<details>
<summary>User request 087b28184384872f — 2026-11-09T05:57:21.154Z</summary>

> SDLC 是否应该在类似 ~/.sdlc/ 中保留一个类似记忆这样的文件夹，因为我希望后续其他 agnet 也使用一致的 SDLC 方法，然后按照项目保留用户在不同的 agent ，以及同一个agent的不同session中的 sdlc 产物

</details>

<!-- intent:event:bc2b3abf560641d3b27ad83628ccb6ae4912c5d2d57d2aa6607c833d259dbd5c -->
<details>
<summary>User request 559e2e27147e2a0f — 2026-11-09T07:04:03.370Z</summary>

> 对比反思原始的 sdlc 的文档，看看我的设计是否有遗失或者增加

</details>

<!-- intent:event:83cf5cd770f14213a267abbed2dabc1f6c3f25cd449c9af193ace0f7882dacde -->
<details>
<summary>User request e5fdf8c0d78eae85 — 2026-11-09T07:30:00.499Z</summary>

> implement：
> 
>  第一，methods/ 不应再成为一套独立维护的方法文档。 方法仍由版本化插件或 skill 发布；~/.sdlc/ 首版记录方法版本和来源即可。需要离线缓存时，再保存对应版本的快照，避免插件里一套、用户目录里又一套。
> 
>  第二，REVIEW.md 是评审政策，不是评审结果。 我上一版目录树漏了它，但也不应给每个任务创建一份独立维护的政策。任务记录所使用的政策版本，具体 findings、修复和批准继续关联 PR 或变更系统。
> 
>  第三，全局事件库不必复制完整聊天。 events.jsonl 可以记录阶段变化、产物版本、参与者和来源引用。完整会话继续使用各 agent 的原始记录；HANDOFF 保持简短、当前、可执行，避免逐渐变成聊天日志。

</details>

<!-- intent:event:8e80057971fe61be615668e6671dae029ebb22ccfa6d931df7f69de2a1ef08e7 -->
<details>
<summary>User request 72aa392d8ba78770 — 2026-11-09T16:54:41.756Z</summary>

> 最终的组织反思是什么？

</details>

<!-- intent:event:75e4156331f34314915763e4172fe5d8901f8104b18727510a5da5b2bcc9a2fc -->
<details>
<summary>User request 8adee5d498936442 — 2026-11-10T07:37:17.705Z</summary>

> 我希望 worktree 保留最小的 sdlc 的文本，只引导当前任务的构建。~/.sdlc/ 中写入全量的其他 agent 的 sdlc，用来统筹这个醒目其他 agent 以及历史agent做了什么，用户的意图是什么。

</details>

<!-- intent:event:adc131aca6b4fb34d59f6a6e677b43217b9d2583454dbfc609981ff989ea8861 -->
<details>
<summary>User request 53a1c5eed7d355dd — 2026-11-10T07:42:31.358Z</summary>

> 我希望 worktree 保留最小的 sdlc 的文本，只引导当前任务的构建。~/.sdlc/ 中写入全量的其他 agent 的 sdlc，用来统筹这个醒目其他 agent 以及历史agent做了什么，用户的意图是什么。

</details>

<!-- intent:event:1d93dcdb2d2ade2737b08f8ab3437f28c038adf5ab9c66f0aa50b2bc2b3e1533 -->
<details>
<summary>User request ec6ffa8f5845b934 — 2026-11-10T07:42:37.128Z</summary>

> 我希望 worktree 保留最小的 sdlc 的文本，只引导当前任务的构建。~/.sdlc/ 中写入全量的其他 agent 的 sdlc，用来统筹这个醒目其他 agent 以及历史agent做了什么，用户的意图是什么。

</details>

<!-- intent:event:7fbb3912476a5ee378c3744264c05a96db5a77724ed8435803e9628d88143ddb -->
<details>
<summary>User request 8ca462657b73d369 — 2026-11-10T07:53:24.427Z</summary>

> worktree 不保留任何文件的设计呢。

</details>

<!-- intent:event:12fa7383e564c9af936129b82329b962f7889a9dbb8daadf52dcfad62d606675 -->
<details>
<summary>User request 08f78fcf4ba0d4bc — 2026-11-10T07:59:31.778Z</summary>

> 最后的设计是什么？

</details>

<!-- intent:event:96cebd3d872b6fe24853fc008cafd3410224e9a65a8c80685f943fd87bbc91d7 -->
<details>
<summary>User request 1324a12dc268b8fa — 2026-11-10T08:03:10.201Z</summary>

> INTENT.md SPEC.md PLAN.md HANDOFF.md 放在 worktree

</details>

<!-- intent:event:29d3fe6848e3cc741adf23ccadc5a3aa67bb3df1480a9b7286d5aae6febb3636 -->
<details>
<summary>User request 8be31f2765cf8703 — 2026-11-10T08:28:18.938Z</summary>

> 考虑多个 agent 在同一个 worktree 的情况

</details>

<!-- intent:event:0d49e6b95aeae3ce956000b09df2c69409295fdaceeb860a6c676cb559fe4893 -->
<details>
<summary>User request e8222c4f4e569934 — 2026-11-10T09:05:01.249Z</summary>

> 模拟一次整个运作逻辑

</details>

<!-- intent:event:08fa44ff53523b98486887086ca87e3dce546b26a65f94694f22a798b0327b90 -->
<details>
<summary>User request 585e1dba390a35dc — 2026-11-13T03:03:00.614Z</summary>

> 以图表的形式发我。

</details>

<!-- intent:event:ee6020c9c022bbce2cb503359b3934391499ab764285ffdc3d5f0f694583d224 -->
<details>
<summary>User request dc46de2d63ae059a — 2026-11-13T03:07:36.885Z</summary>

> 以图表的方式给我。

</details>

<!-- intent:event:d78a320ac61ad6e54ce1b7451421dbb1699f121410a79a1ec81fe164fdbb3327 -->
<details>
<summary>User request 8aecd1a298c1c626 — 2026-11-13T03:13:57.061Z</summary>

> 以图表的方式给我。

</details>

<!-- intent:event:027b6609ea68b10c6bcb1e5a7939a9a128eaae50b5ec426c72a66fd321f90f3f -->
<details>
<summary>User request 900efbb416264951 — 2026-11-13T03:14:14.805Z</summary>

> 不必先做到最强模型才能写论文，但需要一个清晰的新发现，以及足够支撑它的证据

</details>

<!-- intent:event:c62589e0140fdb33a4f60887303a8810fa46c8f818e7c16f7bc4d27bfa3bda6c -->
<details>
<summary>User request 0db40fb8c7786276 — 2026-11-13T06:06:39.592Z</summary>

> 使用图表画出来

</details>

<!-- intent:event:737797025b70d3a3219da296f7d2904a535e41df25c204a9933cbdeaaad2ee0f -->
<details>
<summary>User request 9eeff10499ae1c37 — 2026-11-14T07:58:02.874Z</summary>

> 用纯文字解释看看。

</details>

<!-- intent:event:26d73e5e5d2b9db316baf0e5b901abfddc2504e881c6080134f12f5ac15b28c2 -->
<details>
<summary>User request 63d13c967c2993f3 — 2026-11-14T09:07:14.803Z</summary>

> 反思整个设计。

</details>

<!-- intent:event:8d6d55ffc3f73c33be36f3759af53b5c477d03e41c1a8259b85282197226463e -->
<details>
<summary>User request a961f6774e0de7b3 — 2026-11-14T10:24:21.240Z</summary>

> 如果多个 agent 在一个路径工作，会发生什么？

</details>

<!-- intent:event:78d51ae2414f4cc151a584306c9436d2d38cb452332157674e74c8ee99a84a30 -->
<details>
<summary>User request d9cfc29566354c39 — 2026-11-14T12:12:58.287Z</summary>

> 多个 agent 同时在一个 path 工作会发生什么？

</details>

<!-- intent:event:e50fd6140b503c196a4e45cd14b3ca1b780ab88361d912712bd7b462b2dae88e -->
<details>
<summary>User request 085c16487f38e9b8 — 2026-11-14T12:15:34.960Z</summary>

> 反思整个过程。

</details>

<!-- intent:event:a7b3f46933dcb0e76bac931a22bb1b8c6ebd87ab115bc196e8dc55e7dd72773e -->
<details>
<summary>User request 7c7424e4fa58b466 — 2026-11-14T12:18:35.148Z</summary>

> 多个 agent 同时在一个 path 工作会发生什么？

</details>

<!-- intent:event:36127fa9d1c873de1a41ff3b1655b43b15e6f07edd3aa7743bd9cc87696dc942 -->
<details>
<summary>User request 65d3e41f3c525691 — 2026-11-14T12:28:31.506Z</summary>

> 多个 agent 同时在一个 path 工作会发生什么？

</details>

<!-- intent:event:bf4218d5fb405a86d41f490106643d2eecde9994c2acd3ead1319c6603732be5 -->
<details>
<summary>User request 4891ffe2afe4d525 — 2026-11-14T12:33:20.723Z</summary>

> 多个 agent 同时在一个 path 工作会发生什么？

</details>

<!-- intent:event:3960a6745017ec097cd641b8f53bb506073e6fb35ff0c1570a7108c227238980 -->
<details>
<summary>User request 5742472b03f05d30 — 2026-11-14T12:41:32.834Z</summary>

> 多个 agent 同时在一个 path 工作会发生什么？

</details>
