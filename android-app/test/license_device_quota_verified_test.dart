import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/license.dart';
import 'package:qfremote/ui/license_section.dart';

LicenseMe readSlots(Object? slots) =>
    LicenseMe.tryParse(jsonEncode({'ok': true, 'slots': slots}))!;

void main() {
  test('missing or malformed slots are not actual zero or unlimited', () {
    for (final slots in [
      null,
      {'pc': 1, 'mobile': 2, 'pcMax': 2},
      {'pc': 1, 'mobile': 2, 'pcMax': 'unlimited', 'mobileMax': null},
    ]) {
      final me = readSlots(slots);
      expect(me.slotsVerified, isFalse);
      expect(verifiedDeviceQuota(me), '设备名额尚未核对');
      expect(verifiedDeviceQuotaTotal(me), '—');
    }
  });

  test('explicit numeric limits and contract null display correctly', () {
    final standard = readSlots({'pc': 0, 'mobile': 2, 'pcMax': 2, 'mobileMax': 2});
    final pro = readSlots({'pc': 3, 'mobile': 4, 'pcMax': null, 'mobileMax': null});
    expect(verifiedDeviceQuota(standard), '电脑 0 / 2 · 移动设备 2 / 2');
    expect(verifiedDeviceQuotaTotal(standard), '2 / 4');
    expect(verifiedDeviceQuota(pro), '电脑 3 / 不限 · 移动设备 4 / 不限');
    expect(verifiedDeviceQuotaTotal(pro), '7 / 不限');
  });
}
