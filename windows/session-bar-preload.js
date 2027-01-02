const { contextBridge, ipcRenderer } = require('electron');
// 收编会话栏桥（2.3.2 收编 Windows 线）：会话视图顶部的壳内会话栏——
// 显示当前设备与会话类型，「断开并返回」回设备页（主进程据此真正
// 断开 relay 并卸载会话视图，不是只切走画面）。
let barId = null;
contextBridge.exposeInMainWorld('qfSessionBar', {
  resume: () => ipcRenderer.send('qf-sessionbar-back', 'resume', barId),
  back: () => ipcRenderer.send('qf-sessionbar-back', 'close', barId),
  onState: (cb) => ipcRenderer.on('qf-sessionbar-state', (_e, s) => {
    if (Number.isSafeInteger(s?.barId)) barId = s.barId;
    cb(s);
  }),
  onTheme: (cb) => ipcRenderer.on('qf-theme-state', (e, t) => cb(t))
});
