// EmptyState — CSF story（QFComponents 'empty-state'）。
export default { title: 'QFRemote/EmptyState', component: 'empty-state' };
export const NoDevices = { args: { title: '未添加设备', sub: '设备上线后将显示在这里。', actions: [{ label: '购买密钥', go: 'purchase' }, { label: '重新加载', go: 'devices', kind: 'ghost' }] } };
export const NoShared = { args: { title: '暂无好友共享的设备', sub: '好友把设备共享给您后，将显示在这里。' } };
export const WithEvidence = { args: { ...NoDevices.args, evidence: [
  { icon:'monitor', label:'最近会话设备', value:'本地示例' },
  { icon:'key', label:'本机 ID', value:null },
], note:'仅显示已有信息。' } };
export const Retry = { args: { title:'暂时无法加载', sub:'稍后重试。', actions:[{label:'重新加载',attrs:{'data-retry':'1'}}] } };
