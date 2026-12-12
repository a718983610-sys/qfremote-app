'use strict';
// All peers are local constants. No ipcRenderer, process, user identity, or device bridge exposed.
const { contextBridge } = require('electron');
if (location.protocol === 'qfr-smoke:' && location.hostname === 'fixture') {
  if (location.pathname === '/devices.html') {
    const records = [
      { id:'fixture-online', name:'Sample A', online:true, status:'online' },
      { id:'fixture-offline', name:'Sample B', online:false, status:'offline' }
    ];
    contextBridge.exposeInMainWorld('qfDevices', {
      list:async()=>({ok:true,model:{total:2,onlineCount:1,groups:[{name:'Fixtures',devices:records}]}}),
      onReset(){}, onClear(){}, onTheme(fn){fn('light');},
      open(){throw Error('Device actions are outside this fixture');}
    });
  } else if (location.pathname === '/force-update.html') {
    let draw;
    contextBridge.exposeInMainWorld('qfForce', {
      getState:async()=>({phase:'downloaded'}), onState(fn){draw=fn;}, onProgress(){},
      openInstaller(){draw({phase:'downloaded',error:'Fixture: launch not confirmed'});},
      download(){throw Error('No downloader in this fixture');},
      release(){throw Error('No release mechanism in this fixture');}
    });
  }
}
