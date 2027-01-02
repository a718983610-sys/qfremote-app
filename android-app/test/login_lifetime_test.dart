import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/login_bridge.dart';
import 'package:qfremote/core/session_recovery.dart';

void main() {
  test('cancellation blocks future probes until a new explicit episode', () {
    final ctl = AutoLoginController()
      ..beginEpisode()
      ..cancelPending();
    expect(ctl.cancelled, isTrue);
    expect(
      ctl.next(hasFreshSession: true, hasCredentials: true),
      RecoveryStep.stop,
    );
    ctl.beginEpisode();
    expect(ctl.cancelled, isFalse);
    expect(
      ctl.next(hasFreshSession: true, hasCredentials: true),
      RecoveryStep.restoreSession,
    );
  });
  test(
    'mobile state uses a versioned account and never treats a saved name as a saved password',
    () {
      final p = LoginProbe.parse(
        '{"version":1,"template":"spa","state":"console","username":"alice","rememberPassword":true}',
      );
      expect(p?.isConsole, isTrue);
      expect(p?.spa, isTrue);
      expect(p?.rememberPassword, isNull);
      for (final invalid in [
        '{"version":1,"template":"spa","state":"console","username":""}',
        '{"version":1,"template":"spa","state":"console","username":"alice","manualLogout":true}',
        '{"version":2,"template":"spa","state":"login"}',
      ]) {
        expect(LoginProbe.parse(invalid), isNull);
      }
      for (final panel in ['registration', 'restricted']) {
        expect(
          LoginProbe.parse(
            '{"version":1,"template":"spa","state":"$panel"}',
          )?.passive,
          isTrue,
        );
      }
      expect(
        LoginProbe.parse(
          '{"version":1,"template":"spa","state":"login","manualLogout":true}',
        )?.manualLogout,
        isTrue,
      );
    },
  );
  for (final action in [
    'cancel',
    'new episode',
    'signed in',
    'signed out',
    'new renderer',
  ]) {
    test('a late autofill cannot submit on $action', () async {
      final ctl = AutoLoginController()..beginEpisode();
      final pending = Completer<bool>();
      var clicks = 0, active = true;
      final attempt = ctl.tryCredentialLogin(
        current: () => active,
        fill: () => pending.future,
        submit: () async {
          clicks++;
          return true;
        },
      );
      switch (action) {
        case 'cancel':
          ctl.cancelPending();
        case 'new episode':
          ctl.beginEpisode();
        case 'signed in':
          ctl.onLoginSuccess();
        case 'signed out':
          ctl.onManualLogout();
        case 'new renderer':
          active = false;
      }
      pending.complete(true);
      expect(await attempt, isFalse);
      expect(clicks, 0);
    });
  }
  test(
    'missing submit ends this episode and concurrent ticks cannot submit twice',
    () async {
      final ctl = AutoLoginController()..beginEpisode();
      var fills = 0, clicks = 0;
      Future<bool> go() => ctl.tryCredentialLogin(
        current: () => true,
        fill: () async {
          fills++;
          return true;
        },
        submit: () async {
          clicks++;
          return false;
        },
      );
      expect(await Future.wait([go(), go(), go()]), [false, false, false]);
      expect(fills, 1);
      expect(clicks, 1);
      expect(
        ctl.next(hasFreshSession: false, hasCredentials: true),
        RecoveryStep.stop,
      );
      ctl.beginEpisode();
      expect(
        await ctl.tryCredentialLogin(
          current: () => true,
          fill: () async => true,
          submit: () async => true,
        ),
        isTrue,
      );
    },
  );
  test(
    'a missing fill consumes only one opportunity, an unknown submit is not replayed',
    () async {
      final ctl = AutoLoginController()..beginEpisode();
      var clicks = 0;
      Future<bool> go(bool filled) => ctl.tryCredentialLogin(
        current: () => true,
        fill: () async => filled,
        submit: () async {
          clicks++;
          throw TimeoutException('lost reply');
        },
      );
      expect(await go(false), isFalse);
      expect(await go(true), isFalse);
      expect(clicks, 0);
      ctl.beginEpisode();
      expect(await go(true), isFalse);
      expect(await go(true), isFalse);
      expect(clicks, 1);
    },
  );
}
