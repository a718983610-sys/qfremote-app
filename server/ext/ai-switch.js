'use strict';
/* AI 开关分面（2026-12-13 补改线5）：此前客服/OCR/头像审核共用 ai-config.json
   的单一 enabled，关客服大脑会误杀 OCR 与头像审核，换 GLM 大脑令与总开关冲突。
   现口径：enabled=总开关（关则全关）；supportEnabled/ocrEnabled/imageModEnabled
   为分面开关，缺省开，只关本面。旧配置只有 enabled 时行为不变。 */
function surfaceEnabled(cfg, surface) {
  if (!cfg || cfg.enabled !== true) return false;
  return cfg[surface + 'Enabled'] !== false;
}
module.exports = { surfaceEnabled };
