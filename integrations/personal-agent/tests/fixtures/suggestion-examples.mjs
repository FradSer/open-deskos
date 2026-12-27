// Generic compositions cite host-issued evidence and show either an approved
// action or a read-only owner step.
export const OPENUI_EXAMPLE = `root = Suggestions([s1])
s1 = Suggestion([a1, r1, b1],"commute-anomaly","k-commute",["e0","e1","e2"])
a1 = Advice("今天通勤比平时慢。")
r1 = Readings([c1, c2])
c1 = Reading("今天","52分钟","warn")
c2 = Reading("平时","24分钟")
b1 = ApprovedAction("open")`

export const OPENUI_EXAMPLES = [
  OPENUI_EXAMPLE,
  `root = Suggestions([s1])
s1 = Suggestion([a1, readings1, options1, b1],"commitment-guard","k-guard",["e0","e1","e2"])
a1 = Advice("下一场评审的缓冲时间不足。")
readings1 = Readings([c1, c2])
c1 = Reading("开始时间","14:00")
c2 = Reading("剩余缓冲","12分钟","warn")
options1 = OptionSet([o1, o2])
o1 = Option("搭公交约34分钟，班次待核对","bus")
o2 = Option("线上参加，会议链接待确认","online")
b1 = ApprovedAction("open")`,
  `root = Suggestions([s1])
s1 = Suggestion([a1, t1, b1],"release-pipeline","k-release",["e0","e1"])
a1 = Advice("主线测试已通过，设备验收还需确认。")
t1 = Text("目前只有桌面环境的验证结果。")
b1 = ApprovedAction("open")`,
  `root = Suggestions([s1])
s1 = Suggestion([a1, r1, n1],"intent-review","k-review",["e0"])
a1 = Advice("可以查看待处理事项。")
r1 = Reading("待处理事项","3")
n1 = OwnerStep("打开事项列表，选择要先处理的内容。")`,
  `root = Suggestions([s1])
s1 = Suggestion([a1, body, n1],"intent-training","k-training",["e2","e3"])
a1 = Advice("午间有空，可以安排训练。")
body = Stack([route, note],"vertical")
route = Text("园区西门 → 运动中心")
note = Badge("计划路线 · 起点未核验","neutral")
n1 = OwnerStep("查看预估价")`,
]
