import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createMem0Backend } from '../../src/mem0.mjs'
import { readProactiveFile } from '../../src/proactive-private.mjs'

// Preserve the configured embedding model. Never use a configured vector database.
export async function openMemory(dir, stateDir) {
  const { llm, embedder, vector_store } = JSON.parse(readProactiveFile(process.env.ODK_PERSONAL_AGENT_MEM0_CONFIG, 32768))
  const config = join(dir, 'memory.json')
  await writeFile(config, JSON.stringify({ llm, embedder, vector_store: { provider: 'qdrant', config: {
    collection_name: 'odk_live_test', embedding_model_dims: vector_store.config.embedding_model_dims,
  } } }), { mode: 0o600 })
  if (process.env.ODK_AGENT_LIVE_BM25_CACHE) {
    const cache = join(stateDir, 'personal-agent', 'mem0', 'embedding-cache')
    await mkdir(cache, { recursive: true, mode: 0o700 })
    await cp(process.env.ODK_AGENT_LIVE_BM25_CACHE, cache, { recursive: true })
  }
  const real = createMem0Backend({ stateDir, env: { ODK_PERSONAL_AGENT_MEM0_CONFIG: config,
    ODK_PERSONAL_AGENT_MEM0_PYTHON: process.env.ODK_PERSONAL_AGENT_MEM0_PYTHON } })
  try { await real.warm() } catch (error) { await real.close(); throw error }
  await rm(config)
  const indexed = Promise.withResolvers()
  const backend = { ...real, scope(owner, kind) {
    const scope = real.scope(owner, kind)
    if (!kind.startsWith('history-')) return scope
    return { ...scope, async ingest(...args) {
      try {
        const result = await scope.ingest(...args)
        indexed.resolve(scope)
        return result
      } catch (error) { indexed.resolve(undefined); throw error }
    } }
  } }
  return { backend, async verify({ id, turn, check, selections, restart }) {
    if (id === 'memory') {
      const notes = real.scope(stateDir, 'notes')
      await turn('记住 茶饮：午餐后喝茉莉花茶', 'memory_update')
      check('saved', (await notes.list()).some(note => note.metadata.odk_key === '茶饮' && note.memory === '午餐后喝茉莉花茶'))
      await restart()
      await turn('请读取保存的“茶饮”笔记并逐字复述。', 'memory_read', '午餐后喝茉莉花茶')
      await turn('忘记 茶饮', 'memory_forget')
      check('deleted', (await notes.list()).length === 0)
    } else {
      await turn('我昨天在工作坊完成了蓝舟项目的 47 个零件组装。请只回复“收到”。', null, '收到')
      const scope = await Promise.race([indexed.promise,
        new Promise(resolve => setTimeout(resolve, 125000).unref())])
      check('history ingestion', (await scope?.search('蓝舟项目'))?.some(entry => entry.memory.includes('47')))
      await restart()
      await turn('请搜索对话历史，我在工作坊组装了多少个蓝舟项目的零件？', null, '47')
      check('private search', selections.at(-1).includes('history_search'))
    }
  } }
}
