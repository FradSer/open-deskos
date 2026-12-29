import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
const [build, destination] = process.argv.slice(2)
if (!build || !destination) throw Error('Usage: node bundle.mjs BUILD_DIRECTORY NEW_BUNDLE_DIRECTORY')
const files = [['bootloader/bootloader.bin','0x0'],['partition_table/partition-table.bin','0x8000'],['odk_c6_gateway.bin','0x10000']]
const description = JSON.parse(fs.readFileSync(path.join(build, 'project_description.json'), 'utf8'))
const sdk = 'v6.1.1'
if (description.target !== 'esp32c6' || description.git_revision !== sdk) throw Error(`Expected ESP32-C6 build with ESP-IDF ${sdk}`)
if (description.project_name !== 'odk_c6_gateway' || description.app_bin !== 'odk_c6_gateway.bin' ||
    typeof description.project_version !== 'string' || !description.project_version.trim()) {
  throw Error('Expected a versioned NanoC6 gateway build')
}
const flash = JSON.parse(fs.readFileSync(path.join(build, 'flasher_args.json'), 'utf8'))
if (flash.extra_esptool_args?.chip !== description.target || Object.keys(flash.flash_files ?? {}).length !== files.length ||
    files.some(([relative, address]) => flash.flash_files[address] !== relative)) {
  throw Error('Unexpected NanoC6 flash layout')
}
const artifacts = files.map(([relative, address]) => {
  const bytes = fs.readFileSync(path.join(build, relative))
  if (!bytes.length) throw Error(`Empty firmware artifact: ${relative}`)
  if (relative === description.app_bin) {
    // ESP-IDF places esp_app_desc_t after the 24-byte image and 8-byte segment headers.
    const app = bytes.subarray(32, 32 + 256)
    const field = offset => app.toString('utf8', offset, offset + 32).split('\0', 1)[0]
    if (app.length !== 256 || app.readUInt32LE() !== 0xabcd5432 || field(16) !== description.project_version ||
        field(48) !== description.project_name || field(112) !== description.git_revision) {
      throw Error('Application metadata differs from the NanoC6 build')
    }
  }
  return { name: path.basename(relative), address, bytes }
})
const plan = { board: 'm5stack-nanoc6', chip: 'esp32c6', firmware: '0.1.0', sourceRevision: description.project_version, toolchain: `ESP-IDF ${description.git_revision}`, files: [] }
fs.mkdirSync(destination)
for (const { name, address, bytes } of artifacts) {
  fs.writeFileSync(path.join(destination, name), bytes)
  plan.files.push({ name, address, sha256: crypto.createHash('sha256').update(bytes).digest('hex') })
}
fs.writeFileSync(path.join(destination,'firmware.json'), JSON.stringify(plan, null, 2) + '\n')
console.log(JSON.stringify(plan))
