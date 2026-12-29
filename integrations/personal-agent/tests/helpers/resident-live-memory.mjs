import { createSAG2 } from '../../src/sag2.mjs'

// Read through a separate connection. Reopening the service must not depend on test-owned state.
export async function verifyMemory({ id, stateDir, turn, check, selections, restart }) {
  function notes() {
    const reader = createSAG2({ stateDir })
    try { return reader.scope(stateDir, 'notes').list() } finally { reader.close() }
  }
  if (id === 'memory') {
    await turn('记住 茶饮：午餐后喝茉莉花茶', 'memory_update')
    check('saved', notes().some(row => row.id === '茶饮' && row.text === '午餐后喝茉莉花茶'))
    await restart()
    await turn('请读取保存的“茶饮”笔记并逐字复述。', 'memory_read', '午餐后喝茉莉花茶')
    await turn('忘记 茶饮', 'memory_forget')
    await restart()
    check('deleted', notes().length === 0)
  } else {
    await turn('我昨天在工作坊完成了蓝舟项目的 47 个零件组装。请只回复“收到”。', null, '收到')
    await restart()
    await turn('请搜索对话历史，我在工作坊组装了多少个蓝舟项目的零件？', null, '47')
    check('private search', selections.at(-1).includes('history_search'))
    check('original history stays outside named notes', notes().length === 0)
  }
}
