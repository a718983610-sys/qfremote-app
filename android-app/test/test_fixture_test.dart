import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/test_fixture.dart';

void main() {
  const fixture = 'http://10.0.2.2:8791/start.html';
  bool allowed(String? url, {bool debug = true, String base = fixture}) =>
      isDebugFixtureNavigation(url, debugBuild: debug, testUrl: base);

  test('debug fixture keeps exact emulator origin in WebView', () {
    expect(allowed('http://10.0.2.2:8791/session.html'), isTrue);
    expect(allowed('http://10.0.2.2:8791/#loginpanel'), isTrue);
  });
  test('production and builds without fixture override reject it', () {
    expect(allowed(fixture, debug: false), isFalse);
    expect(allowed(fixture, base: ''), isFalse);
  });
  test('fixture exception cannot authorize another origin', () {
    for (final url in [
      'https://10.0.2.2:8791/',
      'http://10.0.2.2:8792/',
      'http://10.0.2.2.evil.example:8791/',
      'http://user@10.0.2.2:8791/',
      'http://127.0.0.1:8791/',
      'https://example.com/',
      ':::bad',
      null,
    ]) {
      expect(allowed(url), isFalse, reason: url);
    }
  });
  test('arbitrary configured test origin does not get trusted', () {
    expect(allowed('http://example.com/', base: 'http://example.com/start'),
        isFalse);
  });
  // 回归守卫（run 53238934968）：夹具 debug 包若漏带
  // QFR_SESSION_ENGINE=qfr.legacy.mesh.v1，sessionRoot 只给「连接配置
  // 不可用」页，夹具永不加载、看护 session_clicks 恒 0。本测试在
  // android-shots 编译步内运行，漏带当场红，不等模拟器跑完才发现。
  test('android-shots fixture build selects the legacy WebView shell', () {
    final workflow =
        File('../.github/workflows/android-shots.yml').readAsStringSync();
    expect(workflow, contains('--dart-define=QF_TEST_URL='));
    expect(
      workflow,
      contains('--dart-define=QFR_SESSION_ENGINE=qfr.legacy.mesh.v1'),
    );
  });
}
