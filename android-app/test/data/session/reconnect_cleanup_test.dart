import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/data/session/reconnect_policy.dart';
import 'package:qfremote/data/session/reconnect_wiring.dart';

import 'reconnect_wiring_test.dart' show FakeReconnectTransport;

// Only the existing in-memory transport fixture. WidgetTester supplies a virtual clock.
void main() {
  for (final failure in [
    const ReconnectFailure.network(),
    TimeoutException('offline'),
  ]) {
    testWidgets('等待第 2 次时取消：立即收尾，5 秒后无下一次 · ${failure.runtimeType}', (t) async {
      final transport = FakeReconnectTransport()
        ..resumeGate = Completer<ResumeResult>();
      final failed = <ReconnectFailure>[];
      final session = ReconnectSession(
        transport: transport,
        onCredentialFailure: failed.add,
      );
      try {
        await session.start(deviceId: 'test-device-1');
        final result = session.reconnect();
        await t.pump();
        expect(transport.resumeCalls, 1);
        transport.resumeGate!.completeError(failure);
        await t.pump();
        await t.pump(const Duration(milliseconds: 4999));
        expect(transport.resumeCalls, 1);
        session.cancel();
        session.cancel();
        await t.pump();
        final immediate = session.isReconnecting;
        await t.pump(const Duration(seconds: 6));
        expect(transport.resumeCalls, 1);
        expect(immediate, isFalse);
        expect(await result, isFalse);
        expect(failed, isEmpty);
        expect(session.statusText, isEmpty);
      } finally {
        await session.stop();
      }
    });
  }

  testWidgets('重试等待中结束会话，不再冒出错误卡或发起下一次', (t) async {
    final transport = FakeReconnectTransport(
      resumeScript: [const ReconnectFailure.network()],
    );
    final failed = <ReconnectFailure>[];
    final s = ReconnectSession(
      transport: transport,
      onCredentialFailure: failed.add,
    );
    await s.start(deviceId: 'test-device-1');
    final result = s.reconnect();
    await t.pump();
    await s.stop();
    await t.pump(const Duration(seconds: 6));
    expect(await result, isFalse);
    expect(failed, isEmpty);
    expect(transport.resumeCalls, 1);
    expect(s.isReconnecting, isFalse);
    expect(s.statusText, isEmpty);
  });

  testWidgets('点取消后收到迟到的成功，不回报恢复、不再触发后续动作', (t) async {
    final transport = FakeReconnectTransport(resumeScript: ['ok']);
    final trace = <String>[];
    late final ReconnectSession s;
    s = ReconnectSession(
      transport: transport,
      onAttempt: (_) => scheduleMicrotask(s.cancel),
      onHandshakeRedo: (_) async => trace.add('redo'),
      onQueryUnknownJobs: (_) async => trace.add('query'),
      onClearDiscardedInput: () => trace.add('clear'),
      onRestored: () => trace.add('restored'),
    );
    try {
      await s.start(deviceId: 'test-device-1');
      final result = s.reconnect();
      await t.pump();
      expect(transport.resumeCalls, 1);
      expect(await result, isFalse);
      expect(trace, isEmpty);
      expect(await s.hasLiveTicket, isFalse);
      expect(transport.issueCalls, 1);
      expect(s.statusText, isEmpty);
    } finally {
      await s.stop();
    }
  });

  testWidgets('取消后才返回拒绝，不再显示旧错误；未取消时仍一次即停', (t) async {
    for (final cancelled in [true, false]) {
      final transport = FakeReconnectTransport()
        ..resumeGate = Completer<ResumeResult>();
      final failed = <ReconnectFailure>[];
      final s = ReconnectSession(
        transport: transport,
        onCredentialFailure: failed.add,
      );
      try {
        await s.start(deviceId: 'test-device-1');
        final result = s.reconnect();
        await t.pump();
        if (cancelled) s.cancel();
        final status = s.statusText;
        transport.resumeGate!.completeError(
          const ReconnectFailure(ReconnectErrorCode.scopeDenied),
        );
        await t.pump(const Duration(seconds: 10));
        expect(await result, isFalse);
        expect(transport.resumeCalls, 1);
        expect(failed.length, cancelled ? 0 : 1);
        if (cancelled) expect(status, contains('取消'));
        expect(s.statusText, isEmpty);
      } finally {
        await s.stop();
      }
    }
  });

  testWidgets('仅网络故障：5 次各隔 5 秒，用尽后无悬挂状态', (t) async {
    final transport = FakeReconnectTransport(
      resumeScript: [const ReconnectFailure.network()],
    );
    final labels = <String>[];
    final s = ReconnectSession(transport: transport, onAttempt: labels.add);
    try {
      await s.start(deviceId: 'test-device-1');
      final result = s.reconnect();
      await t.pump();
      for (var count = 1; count < 5; count++) {
        expect(s.isReconnecting, isTrue);
        await t.pump(const Duration(milliseconds: 4999));
        expect(transport.resumeCalls, count);
        await t.pump(const Duration(milliseconds: 1));
        expect(transport.resumeCalls, count + 1);
      }
      expect(await result, isFalse);
      expect(labels.length, 5);
      expect(labels.last, contains('第 5 次'));
      expect(s.isReconnecting, isFalse);
      expect(s.statusText, isEmpty);
      await t.pump(const Duration(seconds: 10));
      expect(transport.resumeCalls, 5);
    } finally {
      await s.stop();
    }
  });

  testWidgets('启动中即关闭：过期完成不重建周期计时器', (t) async {
    final transport = FakeReconnectTransport();
    final s = ReconnectSession(transport: transport);
    final starting = s.start(deviceId: 'test-device-1');
    await s.stop();
    final reported = await starting;
    expect(reported, isFalse);
    expect(s.sessionId, isNull);
    expect(s.isReconnecting, isFalse);
    expect(s.statusText, isEmpty);
    // TestWidgetsFlutterBinding also rejects any orphaned periodic timer at teardown.
  });

  testWidgets('未取消的授权拒绝必须一次即停，不得误判为网络重试', (t) async {
    const denial = ReconnectFailure(ReconnectErrorCode.scopeDenied);
    final transport = FakeReconnectTransport(resumeScript: [denial]);
    final failed = <ReconnectFailure>[];
    final s = ReconnectSession(
      transport: transport,
      onCredentialFailure: failed.add,
    );
    try {
      await s.start(deviceId: 'test-device-1');
      final result = s.reconnect();
      await t.pump(const Duration(seconds: 30));
      expect(await result, isFalse);
      expect(transport.resumeCalls, 1);
      expect(failed, [denial]);
      expect(s.isReconnecting, isFalse);
    } finally {
      await s.stop();
    }
  });

  testWidgets('读取前即取消：不提交一次试连、不触发错误卡', (t) async {
    final transport = FakeReconnectTransport(
      resumeScript: [const ReconnectFailure.network()],
    );
    final failed = <ReconnectFailure>[];
    final s = ReconnectSession(
      transport: transport,
      onCredentialFailure: failed.add,
    );
    try {
      await s.start(deviceId: 'test-device-1');
      final result = s.reconnect();
      s.cancel();
      await t.pump();
      expect(transport.resumeCalls, 0);
      expect(await result, isFalse);
      expect(failed, isEmpty);
      expect(s.statusText, isEmpty);
    } finally {
      await s.stop();
    }
  });
  testWidgets('关闭后在同一管理器开新轮：旧结果不得覆盖新轮状态', (t) async {
    final oldGate = Completer<ResumeResult>();
    final transport = FakeReconnectTransport()..resumeGate = oldGate;
    final failed = <ReconnectFailure>[];
    final s = ReconnectSession(
      transport: transport,
      onCredentialFailure: failed.add,
    );
    try {
      await s.start(deviceId: 'test-device-1');
      final old = s.reconnect();
      await t.pump();
      await s.stop();
      final newGate = Completer<ResumeResult>();
      transport.resumeGate = newGate;
      await s.start(deviceId: 'test-device-1');
      final current = s.reconnect();
      await t.pump();
      oldGate.completeError(
        const ReconnectFailure(ReconnectErrorCode.scopeDenied),
      );
      await t.pump();
      expect(await old, isFalse);
      expect(failed, isEmpty);
      expect(s.isReconnecting, isTrue);
      expect(s.statusText, contains('第 1 次'));
      s.cancel();
      newGate.completeError(const ReconnectFailure.network());
      await t.pump();
      expect(await current, isFalse);
      expect(transport.resumeCalls, 2);
      expect(s.statusText, isEmpty);
    } finally {
      await s.stop();
    }
  });

  testWidgets('已进入回调再取消：回调完成后不继续查询、清理或发布恢复', (t) async {
    final transport = FakeReconnectTransport(resumeScript: ['ok']);
    final trace = <String>[];
    final gate = Completer<void>();
    final s = ReconnectSession(
      transport: transport,
      onHandshakeRedo: (_) async {
        trace.add('start');
        await gate.future;
      },
      onQueryUnknownJobs: (_) async => trace.add('query'),
      onClearDiscardedInput: () => trace.add('clear'),
      onRestored: () => trace.add('restored'),
    );
    try {
      await s.start(deviceId: 'test-device-1');
      final result = s.reconnect();
      await t.pump();
      expect(trace, ['start']);
      s.cancel();
      gate.complete();
      await t.pump();
      expect(await result, isFalse);
      expect(trace, ['start']);
      expect(transport.issueCalls, 1);
      expect(s.statusText, isEmpty);
    } finally {
      await s.stop();
    }
  });
}
