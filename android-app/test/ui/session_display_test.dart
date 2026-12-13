import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/constants.dart';
import 'package:qfremote/core/session_display.dart';
import 'package:qfremote/core/session_perf.dart';
import 'package:qfremote/ui/session_tools.dart';
import 'package:qfremote/ui/theme.dart';

const _valid = <String, Object>{
  'v': 1,
  'w': 1920,
  'h': 1080,
  'cw': 320,
  'ch': 180,
  'input': true,
  'drawn': true,
};
const _route = '$kServerOrigin/#session/sample';

class _Fixture {
  int calls = 0;
  int epoch = 10;
  bool ime = false;
  bool available = true;
  final key = GlobalKey<QfSessionToolsState>();
  Object? result = _valid;
  Completer<Object?>? pending;
  late StateSetter set;
  Future<SessionDisplaySnapshot?> read() => readSessionDisplay(
    route: _route,
    current: () => true,
    evaluate: (source) async {
      calls++;
      return pending != null ? pending!.future : result;
    },
  );
  Future<void> mount(WidgetTester t, {double scale = 1}) async {
    t.view.devicePixelRatio = 2;
    t.view.physicalSize = const Size(640, 1136);
    addTearDown(t.view.reset);
    await t.pumpWidget(
      MaterialApp(
        theme: QfTheme.dark(),
        home: StatefulBuilder(
          builder: (context, update) {
            set = update;
            return Scaffold(
              body: MediaQuery(
                data: MediaQuery.of(
                  context,
                ).copyWith(textScaler: TextScaler.linear(scale)),
                child: QfSessionTools(
                  key: key,
                  palette: const QfPalette(QfThemeMode.dark),
                  perf: SessionPerfTracker(),
                  fullscreen: false,
                  initialDock: (right: true, fraction: .4),
                  onDock: (_, _) {},
                  onFullscreen: () {},
                  onSampling: () {},
                  onLeave: () {},
                  onHideKeyboard: ime ? () {} : null,
                  displayEpoch: epoch,
                  readDisplay: available ? read : null,
                ),
              ),
            );
          },
        ),
      ),
    );
    await t.pumpAndSettle();
  }
}

Future<void> _press(WidgetTester t, Finder finder) async {
  await t.ensureVisible(finder);
  await t.pumpAndSettle();
  await t.tap(finder);
  await t.pumpAndSettle();
  expect(t.takeException(), isNull);
}

Future<void> _show(WidgetTester t) async {
  await _press(t, find.byTooltip('会话工具'));
  await _press(t, find.text('显示与输入状态'));
}

void main() {
  test(
    'accept only real dimensions, parse plugin string variants and separate indicators',
    () {
      for (final payload in [
        _valid,
        jsonEncode(_valid),
        jsonEncode(jsonEncode(_valid)),
      ]) {
        final v = SessionDisplaySnapshot.parse(payload)!;
        expect(
          [v.width, v.height, v.cssWidth, v.cssHeight],
          [1920, 1080, 320, 180],
        );
        expect(v.localInput, isTrue);
        expect(v.pictureObserved, isTrue);
      }
      for (final payload in [
        'invalid',
        null,
        '{}',
        {'v': 1},
        {..._valid, 'v': 2},
        {..._valid, 'cw': -1},
        {..._valid, 'ch': 0},
        {..._valid, 'w': '9'},
        {..._valid, 'h': 65536},
        {..._valid, 'w': 1.25},
      ]) {
        expect(SessionDisplaySnapshot.parse(payload), isNull);
      }
      final unknown = SessionDisplaySnapshot.parse({
        ..._valid,
        'drawn': 'true',
        'input': 1,
      })!;
      expect(unknown.pictureObserved, isFalse);
      expect(unknown.localInput, isNull);
    },
  );
  test(
    'no read outside selected console route or after session change',
    () async {
      int calls = 0;
      for (final route in [
        'https://fixture.invalid/#session/sample',
        '$kServerOrigin/foo#session/sample',
        '$kServerOrigin/#devices',
        '$kServerOrigin/?node=sample&viewmode=11',
        _route,
      ]) {
        final r = await readSessionDisplay(
          route: route,
          current: () => route != _route,
          evaluate: (_) async {
            calls++;
            return _valid;
          },
        );
        expect(r, isNull);
      }
      expect(calls, 0);
      var active = true;
      final result = await readSessionDisplay(
        route: _route,
        current: () => active,
        evaluate: (source) async {
          calls++;
          expect(source, endsWith('("$kServerOrigin")'));
          active = false;
          return _valid;
        },
      );
      expect(result, isNull);
      expect(calls, 1);
    },
  );
  testWidgets(
    'read on demand only; keyboard and canvas readiness do not assert remote success',
    (t) async {
      final f = _Fixture();
      await f.mount(t);
      expect(f.calls, 0);
      await _show(t);
      expect(f.calls, 1);
      expect(find.textContaining('本机窗口 320 × 568 dp'), findsOneWidget);
      expect(find.textContaining('本机像素密度 2.00 px/dp'), findsOneWidget);
      expect(find.textContaining('画布缓冲区 1920 × 1080 px'), findsOneWidget);
      expect(find.textContaining('页面显示 320 × 180 CSS px'), findsOneWidget);
      expect(find.textContaining('有效绘图：已观察到'), findsOneWidget);
      expect(find.textContaining('本端输入开关：开启'), findsOneWidget);
      expect(find.textContaining('不能据此确认远端分辨率'), findsOneWidget);
      f.set(() {});
      await t.pump(const Duration(seconds: 5));
      expect(f.calls, 1);
      f.result = {..._valid, 'input': false, 'drawn': false};
      await _press(t, find.text('重新读取'));
      expect(f.calls, 2);
      expect(find.textContaining('本端输入开关：未开启或不可用'), findsOneWidget);
      expect(find.textContaining('有效绘图：未确认'), findsOneWidget);
      f.result = null;
      await _press(t, find.text('重新读取'));
      expect(find.textContaining('没有可核实'), findsOneWidget);
      expect(find.textContaining('1920'), findsNothing);
      f.key.currentState!.handleBack();
      await t.pumpAndSettle();
      expect(find.text('会话工具'), findsOneWidget);
      expect(find.text('返回工具'), findsNothing);
      f.key.currentState!.handleBack();
      await t.pumpAndSettle();
      expect(find.byTooltip('会话工具'), findsOneWidget);
    },
  );
  testWidgets('an adapter error and screen loss discard prior values', (
    t,
  ) async {
    final f = _Fixture();
    await f.mount(t);
    await _show(t);
    f.pending = Completer<Object?>();
    await _press(t, find.text('重新读取'));
    expect(find.textContaining('1920'), findsNothing);
    f.pending!.completeError(StateError('renderer gone'));
    await t.pumpAndSettle();
    expect(find.textContaining('没有可核实'), findsOneWidget);
    expect(find.textContaining('1920'), findsNothing);
    f.pending = Completer<Object?>();
    await _press(t, find.text('重新读取'));
    f.key.currentState!.dismiss();
    await t.pumpAndSettle();
    f.pending!.complete(_valid);
    await t.pumpAndSettle();
    expect(find.textContaining('1920'), findsNothing);
    expect(find.byTooltip('会话工具'), findsOneWidget);
  });
  testWidgets(
    'refresh uses the 40/44 theme target; strips respect pending state',
    (t) async {
      final f = _Fixture();
      await f.mount(t);
      await _show(t);
      final target = find.ancestor(
        of: find.text('重新读取'),
        matching: find.byType(QfButtonTapTarget),
      );
      final button = find.ancestor(
        of: find.text('重新读取'),
        matching: find.bySubtype<TextButton>(),
      );
      await t.ensureVisible(target);
      await t.pumpAndSettle();
      expect(t.getSize(button).height, QfScale.buttonVisualHeight);
      expect(t.getSize(target).height, QfScale.minTouch);
      final area = t.getRect(target);
      f.pending = Completer<Object?>();
      await t.tapAt(area.topCenter + const Offset(0, 1));
      await t.pumpAndSettle();
      expect(f.calls, 2);
      final pendingArea = t.getRect(target);
      await t.tapAt(pendingArea.bottomCenter - const Offset(0, 1));
      await t.pumpAndSettle();
      expect(f.calls, 2);
      f.pending!.complete(_valid);
      await t.pumpAndSettle();
      await t.tapAt(t.getRect(target).bottomCenter - const Offset(0, 1));
      await t.pumpAndSettle();
      expect(f.calls, 3);
    },
  );
  testWidgets('when the adapter is missing there is no dead menu item', (
    t,
  ) async {
    final f = _Fixture()..available = false;
    await f.mount(t);
    await _press(t, find.byTooltip('会话工具'));
    expect(find.text('显示与输入状态'), findsNothing);
    expect(f.calls, 0);
  });
  testWidgets(
    'rotation and IME invalidate the reading; 2× font retains action reachability',
    (t) async {
      final f = _Fixture();
      await f.mount(t, scale: 2);
      await _show(t);
      t.view.physicalSize = const Size(1232, 392);
      await t.pumpAndSettle();
      expect(find.textContaining('窗口已变化'), findsOneWidget);
      expect(find.textContaining('1920'), findsNothing);
      expect(f.calls, 1);
      await _press(t, find.text('重新读取'));
      expect(f.calls, 2);
      expect(find.textContaining('1920'), findsOneWidget);
      f.set(() => f.ime = true);
      await t.pumpAndSettle();
      expect(find.textContaining('窗口已变化'), findsOneWidget);
      expect(find.textContaining('1920'), findsNothing);
      await _press(t, find.text('返回工具'));
      expect(find.text('收起系统键盘'), findsOneWidget);
    },
  );
  testWidgets(
    'pending reads are bounded; refresh cannot overlap; late results are discarded',
    (t) async {
      final f = _Fixture()..pending = Completer<Object?>();
      await f.mount(t);
      await _show(t);
      expect(find.textContaining('正在读取当前画布'), findsOneWidget);
      final refresh = t.widget<TextButton>(
        find.ancestor(
          of: find.text('重新读取'),
          matching: find.bySubtype<TextButton>(),
        ),
      );
      expect(refresh.onPressed, isNull);
      expect(f.calls, 1);
      await t.pump(const Duration(seconds: 4));
      await t.pumpAndSettle();
      expect(find.textContaining('没有可核实'), findsOneWidget);
      f.pending!.complete(_valid);
      await t.pumpAndSettle();
      expect(find.textContaining('1920'), findsNothing);
      f.pending = Completer<Object?>();
      await _press(t, find.text('重新读取'));
      f.set(() => f.epoch++);
      await t.pumpAndSettle();
      f.pending!.complete(_valid);
      await t.pumpAndSettle();
      expect(find.byTooltip('会话工具'), findsOneWidget);
      expect(find.textContaining('1920'), findsNothing);
    },
  );
}
