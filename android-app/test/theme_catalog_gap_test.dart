import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/ui/settings_page.dart';
import 'package:qfremote/core/license.dart';
void main() {
  test('catalog has custom pro theme', () {
    expect(kThemeCatalog.length, 7);
    expect(kThemeCatalog.last.$1, 'custom');
    expect(kThemeCatalog.last.$4, isTrue);
  });
  test('entitlement parse and expiry', () {
    final me = LicenseMe.tryParse('{"ok":true,"entitlement":{"proActive":true,"proUntil":2000}}')!;
    expect(me.proActiveAt(1000), isTrue);
    expect(me.proActiveAt(3000), isFalse);
  });
}
