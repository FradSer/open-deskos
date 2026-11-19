'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawnSync } = require('node:child_process')
const { protectNativeCommand, ensureStateDirectory } = require('../src/config-protection.cjs')

test('gateway state cannot be placed in an original agent root, including through a symlink', t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-native-config-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const agent = path.join(home, '.pi', 'agent')
  fs.mkdirSync(agent, { recursive: true })
  fs.symlinkSync(agent, path.join(home, 'alias'))
  assert.throws(() => ensureStateDirectory(path.join(agent, 'gateway'), { home }), /agent root/i)
  assert.throws(() => ensureStateDirectory(path.join(home, 'alias', 'gateway'), { home }), /agent root/i)
  assert.equal(fs.existsSync(path.join(agent, 'gateway')), false)
  assert.equal(ensureStateDirectory(path.join(home, 'gateway'), { home }), path.join(home, 'gateway'))
  const additional=path.join(home,'additional-agent')
  assert.throws(()=>ensureStateDirectory(path.join(additional,'gateway'),{home,readOnlyPaths:[additional]}),/agent root/i)
  assert.equal(fs.existsSync(additional),false,'refuse the path before making any directory')
})

test('the OS protects additional native provider configuration', {skip:process.platform!=='darwin'}, t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'odk-extra-config-')))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const config=path.join(home,'additional-agent'),state=path.join(home,'gateway')
  fs.mkdirSync(config);fs.mkdirSync(state,{mode:0o700});fs.writeFileSync(path.join(config,'settings.json'),'original')
  const program=`const fs=require('fs');try{fs.writeFileSync(${JSON.stringify(path.join(config,'settings.json'))},'changed');process.exitCode=8}catch(e){if(!['EACCES','EPERM'].includes(e.code))throw e}fs.writeFileSync(${JSON.stringify(path.join(state,'native-record'))},'record')`
  const command=protectNativeCommand(process.execPath,['-e',program],{home,cwd:home,readOnlyPaths:[config]})
  const result=spawnSync(command.command,command.args,{encoding:'utf8',timeout:10000})
  assert.equal(result.status,0,result.stderr)
  assert.equal(fs.readFileSync(path.join(config,'settings.json'),'utf8'),'original')
  assert.equal(fs.readFileSync(path.join(state,'native-record'),'utf8'),'record')
})

test('native agents may append records while the OS refuses configuration writes', { skip: process.platform !== 'darwin' ? 'macOS native configuration protection' : false }, t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-native-profile-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  for (const [agent, name] of [['.pi/agent', 'settings.json'], ['.codex', 'config.toml'], ['.claude', 'settings.json']]) {
    const dir = path.join(home, agent)
    fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true })
    fs.writeFileSync(path.join(dir, name), 'original')
  }
  const program = `const fs=require('node:fs'),path=require('node:path');let denied=0;for(const [a,n] of [['.pi/agent','settings.json'],['.codex','config.toml'],['.claude','settings.json']]){const dir=path.join(${JSON.stringify(home)},a);try{fs.writeFileSync(path.join(dir,n),'changed')}catch(e){if(['EPERM','EACCES'].includes(e.code))denied++;else throw e}fs.appendFileSync(path.join(dir,'sessions','native.jsonl'),'native record\\n')}if(denied!==3)process.exit(8)`
  const command = protectNativeCommand(process.execPath, ['-e', program], { home, cwd: home })
  const result = spawnSync(command.command, command.args, { encoding: 'utf8', timeout: 10000 })
  assert.equal(result.status, 0, result.stderr)
  for (const [agent, name] of [['.pi/agent', 'settings.json'], ['.codex', 'config.toml'], ['.claude', 'settings.json']]) {
    assert.equal(fs.readFileSync(path.join(home, agent, name), 'utf8'), 'original')
    assert.equal(fs.readFileSync(path.join(home, agent, 'sessions', 'native.jsonl'), 'utf8'), 'native record\n')
  }
})
