import 'package:qfremote/core/license.dart';

void expect(bool condition, String message) {
  if (!condition) throw StateError(message);
}
void main() {
  final legacy = LicenseMe.tryParse('{"ok":true,"slots":{"pc":1,"mobile":1}}')!;
  expect(legacy.slotsPcMax == 2, 'computer fallback must be two');
  expect(legacy.slotsMobileMax == 2, 'phone fallback must be two');
  final ordinary = LicenseMe.tryParse('{"ok":true,"slots":{"pc":2,"mobile":2,"pcMax":2,"mobileMax":2}}')!;
  expect(ordinary.slotsMobileMax == 2, 'standard mobile cap must be two');
  final pro = LicenseMe.tryParse('{"ok":true,"slots":{"pc":5,"mobile":7,"pcMax":null,"mobileMax":null}}')!;
  expect(pro.slotsPcMax == null && pro.slotsMobileMax == null, 'explicit unlimited must survive parsing');
  final missing = LicenseMe.tryParse('{"ok":true}')!;
  expect(missing.slotsPcMax == 2 && missing.slotsMobileMax == 2, 'absence is the standard fallback');
  // 5 Android quota assertions passed (no print: avoid_print lint).
}
