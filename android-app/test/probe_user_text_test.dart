import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/services/probe.dart';

void main() {
  test('探活失败不把异常原文放进用户文案', () {
    final at = DateTime(2026, 12, 15, 8, 1, 2);
    final failed = ProbeResult(
      ok: false,
      at: at,
      elapsedMs: 6000,
      error: 'TimeoutException after 0:00:06.000000: Future not completed',
    );
    final text = failed.describe();
    expect(text, '服务器不可达（08:01:02）');
    expect(text, isNot(contains('Exception')));
    expect(text, isNot(contains('Future not completed')));

    final http = ProbeResult(
      ok: false,
      at: at,
      elapsedMs: 40,
      statusCode: 503,
      error: 'HTTP 503',
    );
    expect(http.describe(), '服务器异常（HTTP 503，08:01:02）');
  });
}
