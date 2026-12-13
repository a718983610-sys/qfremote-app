// StatCard — CSF story（QFComponents 'stat-card'，Grafana Stat 式小面板）。
export default { title: 'QFRemote/StatCard', component: 'stat-card' };
export const Online = { args: { icon: 'monitor', label: '在线设备', value: '3', sub: '共 5 台' } };
export const Offline = { args: { icon: 'monitor', label: '离线设备', value: '2', sub: '最后在线 2 小时前' } };
export const ZeroAndUnknown = { args: { heading: '积分概览', metrics: [
  { label: '当前积分', value: 0 }, { label: '累计在线', value: null },
  { label: '今日已得 / 上限', value: '0 / 10' }
] } };
