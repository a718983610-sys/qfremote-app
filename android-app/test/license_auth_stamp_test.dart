import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/license.dart';
import 'package:qfremote/core/session_recovery.dart';

void main() {
  final now = DateTime(2026, 12, 15, 12);

  test('成功读到许可快照时，五分钟内的旧 401 不算这次过期', () {
    expect(
      licenseReadIsAuthDead(
        authDead: false,
        hasSnapshot: true,
        lastAuthFailureAt: now.subtract(const Duration(minutes: 1)),
        now: now,
      ),
      isFalse,
    );
    expect(
      licenseReadIsAuthDead(
        authDead: true,
        hasSnapshot: false,
        lastAuthFailureAt: now,
        now: now,
      ),
      isTrue,
    );
    expect(
      licenseReadIsAuthDead(
        authDead: false,
        hasSnapshot: false,
        lastAuthFailureAt: now.subtract(const Duration(minutes: 1)),
        now: now,
      ),
      isTrue,
    );
  });

  test('2xx 清掉鉴权失败时间，401 重新记下', () {
    final previous = now.subtract(const Duration(minutes: 1));
    expect(
      authFailureStampAfterResponse(
        previous: previous,
        statusCode: 200,
        now: now,
      ),
      isNull,
    );
    expect(
      authFailureStampAfterResponse(previous: null, statusCode: 401, now: now),
      now,
    );
    expect(
      authFailureStampAfterResponse(
        previous: previous,
        statusCode: 500,
        now: now,
      ),
      previous,
    );
  });

  test('退出把代数再加一后，这次控制台到达不再点亮框架', () {
    expect(
      consoleArrivalStillCurrent(markedGeneration: 6, generationNow: 6),
      isTrue,
    );
    expect(
      consoleArrivalStillCurrent(markedGeneration: 6, generationNow: 7),
      isFalse,
    );
  });
}
