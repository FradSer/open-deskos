const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const root = process.env.ODK_SHELL_ROOT || path.dirname(__dirname)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 320, height: 480 })
  await win.loadFile(path.resolve(root, 'src/renderer/index.html'))
  await new Promise(r => setTimeout(r, 2200))
  const out = await win.webContents.executeJavaScript(`(() => {
  const page=document.querySelector('[data-page-id="home"]');
  const tiles=[...page.querySelectorAll('.widget')].map(e=>e.getBoundingClientRect());
  page.scrollTo({top:page.scrollHeight,behavior:'instant'});
  const last=[...page.querySelectorAll('.widget')].at(-1).getBoundingClientRect(),box=page.getBoundingClientRect();
  return {scrollH:page.scrollHeight,clientH:page.clientHeight,scrollTop:page.scrollTop,lastB:+last.bottom.toFixed(1),lastT:+last.top.toFixed(1),boxB:+box.bottom.toFixed(1),boxT:+box.top.toFixed(1),overflowY:getComputedStyle(page).overflowY,tiles:tiles.length};
  })()`)
  console.log('SCROLL ' + JSON.stringify(out))
  app.exit(0)
}).catch(error => {
  console.error(error)
  app.exit(1)
})
