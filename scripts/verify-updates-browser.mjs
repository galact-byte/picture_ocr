import assert from 'node:assert/strict';
import { preview } from 'vite';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { connectBrowser } from './browser-test-client.mjs';
const output = path.resolve('.trellis/.runtime/update-ui'); mkdirSync(output, { recursive: true });
const report = []; const baselines = new Map();
const existing = process.argv.find(value => value.startsWith('--existing='));
let server, chrome, profile, client, injection;
const fixture = `(() => {
  const listeners = new Set(), readiness = new Set();
  let state = {status:'current',currentVersion:'0.13.1',message:'当前已是最新稳定版。'};
  window.updateQA = { calls:{check:0,download:0,cancel:0,install:0}, errors:[], emit(next) { state={currentVersion:'0.13.1',...next}; listeners.forEach(fn=>fn(state)); }, count:()=>listeners.size, readiness:()=>[...readiness].every(fn=>fn()) };
  addEventListener('error',event=>updateQA.errors.push(event.message));
  addEventListener('unhandledrejection',event=>updateQA.errors.push(String(event.reason)));
  window.evidenceUpdater = {
    getState:async()=>state, lastResult:async()=>null,
    onState:fn=>{listeners.add(fn);return()=>listeners.delete(fn)},
    onReadinessRequest:fn=>{readiness.add(fn);return()=>readiness.delete(fn)},
    async check(){updateQA.calls.check++;updateQA.emit({status:'checking',message:'正在检查正式稳定版…'}); await new Promise(r=>setTimeout(r,200));updateQA.emit({status:'available',version:'0.14.0',size:10485760,message:'发现新版本 0.14.0。'});return state},
    async download(){updateQA.calls.download++;updateQA.emit({status:'downloading',version:'0.14.0',size:10485760,transferred:5242880,message:'正在下载更新…'});return state},
    async cancel(){updateQA.calls.cancel++;updateQA.emit({status:'available',version:'0.14.0',size:10485760,message:'下载已取消，可重新下载。'})},
    async install(){updateQA.calls.install++;if(!updateQA.readiness())throw Error('工作台尚未就绪');updateQA.emit({status:'installing',version:'0.14.0',message:'正在准备重启安装，请勿关闭电脑。'})}
  };
})();`;
try {
  let port;
  if (existing) port = Number(existing.split('=')[1]);
  else {
    server = await preview({ preview:{ host:'127.0.0.1', port:0, open:false } });
    const reservation = createServer(); await new Promise(resolve=>reservation.listen(0,'127.0.0.1',resolve)); port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
    profile=mkdtempSync(path.join(output,'profile-'));
    chrome=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--no-first-run','--no-proxy-server','--window-size=1360,940',`--remote-debugging-port=${port}`,`--user-data-dir=${profile}`,`http://127.0.0.1:${server.httpServer.address().port}/`],{stdio:'ignore'});
  }
  client=await connectBrowser(port);
  const evaluate=expression=>client.evaluate(expression);
  const wait=async expression=>{for(let n=0;n<120;n++){if(await evaluate(expression))return;await delay(75)}throw Error('界面条件超时：'+expression)};
  const click=async text=>{await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b||b.disabled)throw Error('按钮不可用：'+${JSON.stringify(text)});b.click()})()`);await delay(60)};
  const capture=async name=>{await delay(150);const image=await client.send('Page.captureScreenshot',{format:'png'});writeFileSync(path.join(output,name),Buffer.from(image.data,'base64'))};
  const setViewport=async width=>{
    await client.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
    await evaluate(`(async()=>{
      await document.fonts.ready;
      const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
      await frame(); await frame();
      // 既有控件的 transition-all 会在断点切换时过渡 flex-basis，须等待真实动画终态。
      await Promise.all(document.querySelector('header').getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})));
      await frame(); await frame();
    })()`);
    assert.equal(await evaluate('innerWidth'),width);
  };
  const measure=`(()=>{const header=document.querySelector('header');const style=b=>{const s=getComputedStyle(b),r=b.getBoundingClientRect();return{text:b.textContent.trim(),className:b.className,width:r.width,height:r.height,font:s.font,borderRadius:s.borderRadius,color:s.color,background:s.backgroundColor}};return{height:header.getBoundingClientRect().height,buttons:[...header.querySelectorAll('button')].filter(b=>!['检查更新','发现更新'].includes(b.textContent.trim())).map(style),width:innerWidth,scrollWidth:document.documentElement.scrollWidth}})()`;
  await client.send('Page.enable'); await client.send('Page.bringToFront'); await client.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  await client.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await client.send('Page.reload',{ignoreCache:true}); await wait('!!document.querySelector("nav button")');
  await wait(`window.evidenceUpdater?.getState().then(s=>s.host==='hosted-web' && s.status==='current')`);
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='检查更新')`),true);
  for(const view of ['多系统项目','独立系统']) {
    await wait(`Array.from(document.querySelectorAll('nav button')).some(b=>b.textContent.trim().startsWith(${JSON.stringify(view)}))`);
    await evaluate(`Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim().startsWith(${JSON.stringify(view)})).click()`);await delay(100);
    for(const width of [375,768,1024,1280,1440]) {
      await setViewport(width);
      const baseline=await evaluate(measure);assert.equal(baseline.scrollWidth,baseline.width);baselines.set(view+width,baseline);
    }
  }
  report.push('静态 Web 入口可检查当前部署版本，375/768/1024/1280/1440 五个视口、两种首页视图无横向溢出');
  injection=await client.send('Page.addScriptToEvaluateOnNewDocument',{source:fixture});
  await client.send('Page.reload',{ignoreCache:true});await wait('!!window.updateQA && updateQA.count()===1');
  for(const view of ['多系统项目','独立系统']) {
    await evaluate(`Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent.trim().startsWith(${JSON.stringify(view)})).click()`);await delay(100);
    for(const width of [375,768,1024,1280,1440]) {
      await setViewport(width);
      const actual=await evaluate(measure);
      assert.equal(actual.scrollWidth,actual.width,'追加入口后不得横向溢出');
      assert.deepEqual(actual.buttons,baselines.get(view+width).buttons,'原按钮样式、尺寸及相对顺序不得改变');
      if(width>=1024)assert.deepEqual(actual,baselines.get(view+width),'桌面宽度的 Header 高度不得改变');
      assert.equal(await evaluate(`(()=>{const b=[...document.querySelectorAll('header button')].find(b=>b.textContent.trim()==='检查更新');return b.nextElementSibling?.getAttribute('aria-label')==='存储设置' && b.className===b.nextElementSibling.className})()`),true);
      assert.equal(await evaluate(`(()=>{
        const reference=document.querySelector('header button[aria-label="存储设置"] svg');
        const expected=getComputedStyle(reference);
        return ['检查更新','模板预设'].every(label=>{
          const button=[...document.querySelectorAll('header button')].find(b=>b.textContent.trim()===label);
          const icon=button.querySelector('svg');
          if(!icon)return false;
          const style=getComputedStyle(icon), path=icon.querySelector('path');
          return style.width===expected.width && style.height===expected.height && style.color===expected.color
            && icon.getAttribute('fill')==='none' && icon.getAttribute('stroke')==='currentColor'
            && icon.getAttribute('aria-hidden')==='true' && icon.getAttribute('focusable')==='false'
            && path?.getAttribute('stroke-width')==='2' && path.getAttribute('stroke-linecap')==='round'
            && path.getAttribute('stroke-linejoin')==='round';
        });
      })()`),true,'更新与模板入口应有与存储设置同尺寸、同色、同描边风格的装饰性图标');
      await capture(`header-${view==='多系统项目'?'groups':'independent'}-${width}.png`);
    }
  }
  report.push('桌面桥测试桩：375/768/1024/1280/1440，两种首页视图，无横向溢出；原控件样式、尺寸和相对顺序一致，1024px 起 Header 高度与 Web 端一致');
  await setViewport(1280);
  await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='检查更新');b.focus();b.click()})()`);await wait('!!document.querySelector("[data-desktop-update-dialog]")');
  assert.match(await evaluate('document.querySelector("[data-desktop-update-dialog]").textContent'),/最新稳定版/);
  await click('重新检查');await wait('document.body.textContent.includes("下载更新")');
  await capture('dialog-available-1280.png');
  await evaluate(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='下载更新');b.click();b.click();b.click()})()`);await delay(100);
  assert.equal(await evaluate('updateQA.calls.download'),1);
  assert.equal(await evaluate('Number(document.querySelector("[role=progressbar]").getAttribute("aria-valuenow"))'),5242880);
  await capture('dialog-downloading-1280.png');
  await click('关闭');await click('检查更新');assert.equal(await evaluate('!!document.querySelector("[role=progressbar]")'),true);
  await click('取消下载');assert.equal(await evaluate('updateQA.calls.cancel'),1);
  await evaluate(`updateQA.emit({status:'error',message:'GitHub 更新请求失败（HTTP 403），请稍后重试。'})`);await delay(60);await click('重新检查');await wait('document.body.textContent.includes("下载更新")');
  await evaluate(`updateQA.emit({status:'ready',version:'0.14.0',size:10485760,message:'更新已下载并通过校验。'})`);await delay(80);await wait('updateQA.readiness()');
  await capture('dialog-ready-1280.png');
  await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await delay(80);
  assert.equal(await evaluate('!!document.querySelector("[data-desktop-update-dialog]")'),false);
  assert.equal(await evaluate('document.activeElement.textContent.trim()'),'发现更新');
  await click('发现更新');
  await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers:8});await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers:8});
  assert.equal(await evaluate('document.querySelector("[data-desktop-update-dialog]").contains(document.activeElement)'),true);
  await click('重启并安装');await wait('document.querySelector("fieldset").disabled');
  assert.equal(await evaluate('updateQA.calls.install'),1);
  assert.equal(await evaluate('document.querySelector("[aria-label=关闭更新窗口]").disabled'),true);
  await evaluate(`updateQA.emit({status:'ready',version:'0.14.0',message:'模拟安装准备失败，旧版仍可使用。'})`);await delay(80);assert.equal(await evaluate('document.querySelector("fieldset").disabled'),false);
  report.push('最新、检查、可下载、进度、取消、失败重试、三连击只下载一次、后台继续、就绪、安装锁及失败恢复、真实 Escape/Tab 与焦点恢复');
  await click('稍后安装');
  await click('模板预设');await wait('!!document.querySelector("#preset-dialog-title")');
  assert.equal(await evaluate('document.querySelector("#preset-dialog-title").textContent'),'模板预设');
  await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await wait('!document.querySelector("#preset-dialog-title")');
  report.push('模板入口图标与存储设置风格一致；模板弹窗可打开并用 Escape 关闭');
  await click('新建项目');await wait('!!document.querySelector("[role=dialog]")');assert.equal(await evaluate('updateQA.readiness()'),false);
  await evaluate(`document.querySelector('[role=dialog] button[aria-label="关闭"]')?.click()`);await delay(80);
  assert.equal(await evaluate('updateQA.count()'),1);
  assert.deepEqual(await evaluate('updateQA.errors'),[]);
  const failed=await evaluate('performance.getEntriesByType("resource").filter(e=>e.responseStatus>=400).map(e=>e.name)');assert.deepEqual(failed,[]);
  report.push('其他首页弹窗阻止安装；订阅未重复；无捕获的页面异常及失败资源请求');
  writeFileSync(path.join(output,'report.json'),JSON.stringify({kind:'正式生产构建、可见真实 Chrome；更新服务使用桥测试桩，不冒充真实下载或便携生命周期',report},null,2));
  console.log(report.join('\n'));
} finally {
  if(client&&injection){await client.send('Page.removeScriptToEvaluateOnNewDocument',{identifier:injection.identifier});await client.send('Page.reload',{ignoreCache:true})}
  client?.close();chrome?.kill();
  if(server){server.httpServer.closeAllConnections();await new Promise(resolve=>server.httpServer.close(resolve))}
  if(profile){await delay(500);try{rmSync(profile,{recursive:true,force:true})}catch{}}
}
