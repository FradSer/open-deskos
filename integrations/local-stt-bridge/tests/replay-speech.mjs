// Opt in only. Generate new synthetic files on macOS or replay verified files on loopback.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const [action, directory, port] = process.argv.slice(2)
const generate = action === '--generate'
if (!directory || !(generate ? !port : action === '--replay' && /^\d{1,5}$/.test(port) && +port > 0 && +port <= 65535)) {
  throw Error('Use --generate NEW_DIRECTORY or --replay DIRECTORY PORT')
}

const samples = [
  ['main', 'soil170', 'Tingting', 170, '请告诉我桌上植物现在的土壤湿度。', 'c937afe23f12141f682f8eb934e8126581f2110fff28ccf0ecc013a3d531cd95'],
  ['main', 'soil120', 'Tingting', 120, '请告诉我桌上植物现在的土壤湿度。', 'edbdc698583500dc11c32db49a459278389f977894450d80ed423889f2c8bf9a'],
  ['main', 'soil195', 'Tingting', 195, '请告诉我桌上植物现在的土壤湿度。', '9295fc68dce3274dfbac9ca3d7c4a39549c6044c6feed7792941e48d05415b0c'],
  ['main', 'temp', 'Tingting', 170, '请告诉我桌上植物现在的土壤温度。', 'c1a8e415cd4800d7649d9177db6b182606566f9a25016aa4279ca1c5035d7429'],
  ['main', 'air', 'Tingting', 170, '房间里的空气湿度是多少？', 'b09c409eb87060f6e5b4105da10c4fbb5cc21cf4b9524996fd6067d9155c56fc'],
  ['main', 'airTemp', 'Tingting', 170, '现在房间里的温度是多少？', 'e88e7e026c07832fc20662cadd9a8968ace56e2a8d49d409aaaa4688c01d41d5'],
  ['main', 'meeting', 'Tingting', 170, '请告诉我明天的会议安排。', '4a5d6a3c8c36f7002109433c8137a89c28743dceeae88de1679a04681d67d814'],
  ['main', 'timer', 'Tingting', 170, '请设置一个五分钟的倒计时。', '2cc0e06e50914b472f8d92a5dc96a6fb7cf2aa7d2a34212951e3bfb64e2d4b42'],
  ['holdout', 'weekday', 'Tingting', 170, '今天是星期几？', 'a9d9afa1c844810a59d0c671104756b5934c33b455f6fb1f69d0df196c24d4b1'],
  ['holdout', 'lamp', 'Tingting', 170, '请把客厅的灯关掉。', '5d1b24d68d0f65a809a2e36206927f8cb1a48276912ac5e3045832918d167608'],
  ['holdout', 'clock', 'Samantha', 170, 'What time is it?', '5594bc3d42bae7fe129f0332a2330a3510b18aff765bcb86cd151c5be93ee1b0'],
  ['holdout', 'door', 'Samantha', 170, 'Is the front door open?', '3c235598e3b4f3151d61fa023b83cb1bb31ff985695ae696c1d3f20f8caff2d9'],
  ['additional', 'light', 'Tingting', 160, '书房的光线太暗了。', '16839cb93ef510aa965dca28a3c01c77a564e2b83b7fb88801dd8912bb3adf53'],
  ['additional', 'book', 'Tingting', 175, '我想去图书馆借书。', '32d2d3c4668832a29bf3e8e5d8e0a7dc254ad955ca1cbf4f2f3d204fea3fe41f'],
  ['additional', 'path', 'Tingting', 180, '从这里走到地铁站需要多久？', 'f98c67a886ce874868d49644eb25be2cc217b10ce1466752faf98baf9bae74bc'],
  ['additional', 'humidity', 'Tingting', 160, '打开加湿器会提高室内湿度吗？', '06f6f1d74bab07fe544e03d09bcc99d8e4170103c4998276b973ef506590ee89'],
  ['additional', 'moderate', 'Tingting', 170, '适度运动对身体好。', '41b536f16066dc8590586e6f50a4a13b0151ccc791e0398235a65f15c88c0191'],
  ['additional', 'poem', 'Tingting', 165, '请把这首诗读一遍。', '864b276cd9e05c670e05ab96e3bc852b7baf1a4361d6f3b90c356e8cf0fcac5c'],
  ['additional', 'temperature', 'Tingting', 175, '热水壶里的水温是多少？', 'fb77441f841e6c45ec554a60a14999aee469036c1b4306907ae24efb0f1ab3e4'],
  ['additional', 'chimes', 'Tingting', 170, '二十分钟后提醒我关火。', '02d07fa26ba7109ca7b06621899acbeab197ab5559fa56686c5500762302836e'],
  ['additional', 'news', 'Samantha', 175, 'Read the news headlines.', 'f0ceb4de09bf350025d5971883be3494a1472e0bd1043ad9d895d9d71311aa86'],
  ['additional', 'sound', 'Samantha', 165, 'Turn down the volume.', '0992f871d0e15b78cb080d2cdf305e56e15acf40f9d48b408c01c7ddcf4694cc'],
  ['additional', 'alarm', 'Samantha', 165, 'Set an alarm for seven.', '1f2e31425a385ff634183105d7195f5a82a0fd0b094696ae00b66b4749044c6c'],
  ['additional', 'milk', 'Samantha', 175, 'Add milk to my shopping list.', 'a1dc5b052a1bfd49d159332ca6aeb1a0ecc21baabfc10ae307a6c2164799c650'],
]

const normalize = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
if (generate) mkdirSync(directory, { mode: 0o700 })
for (const [group, name, voice, rate, expected, digest] of samples) {
  const wav = join(directory, name + '.wav')
  if (generate) {
    const aiff = join(directory, name + '.aiff')
    execFileSync('/usr/bin/say', ['-v', voice, '-r', String(rate), '-o', aiff, expected])
    execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
    rmSync(aiff)
  }
  const audio = readFileSync(wav)
  if (createHash('sha256').update(audio).digest('hex') !== digest) throw Error('Different audio for ' + name)
  if (generate) continue
  const start = performance.now()
  const response = execFileSync('curl', [
    '-q', '--noproxy', '*', '-fsS', '--max-filesize', '65536', '-m', '45',
    '-F', 'file=@-;filename=sample.wav;type=audio/wav', '-F', 'language=auto',
    '-F', 'translate=false', '-F', 'response_format=json', 'http://127.0.0.1:' + port + '/inference',
  ], { input: audio })
  const { text } = JSON.parse(response)
  const exact = normalize(text) === normalize(expected)
  console.log(JSON.stringify({ group, name, expected, text, exact, ms: Math.round(performance.now() - start) }))
  if (!exact) process.exitCode = 1
}
