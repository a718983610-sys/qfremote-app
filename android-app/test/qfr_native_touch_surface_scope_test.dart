import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_touch5.dart';
import 'package:qfremote/ui/product_native_page.dart';

final class ScopePort implements QfrTouchPort {
  ScopePort(this.permissions);
  final Set<String> permissions;
  int delivered = 0;
  Completer<String>? pending;
  QfrTouchGate? gate;
  int _scrollSeq = 0;
  final List<Map<String, Object>> scrollPayloads = [];
  final List<QfrTouchAction> gestureActions = [];
  final List<(QfrTouchAction, Map<String, Object>)> gestureCalls = [];
  Completer<void>? holdScrollAck;
  bool allowGestures = false;

  @override
  bool permits(String permission, QfrTouchScope scope) =>
      permissions.contains(permission);

  @override
  Future<String> begin(QfrTouchAction action, QfrTouchScope scope) async {
    delivered++;
    if (action == QfrTouchAction.scroll || allowGestures) {
      gestureActions.add(action);
      _scrollSeq++;
      return '00000000-0000-4000-8000-${_scrollSeq.toRadixString(16).padLeft(12, '0')}';
    }
    if (pending case final waiter?) return waiter.future;
    throw StateError('No operation should be sent by this test');
  }

  @override
  Future<QfrTouchReceipt> finish(
    String id,
    QfrTouchAction action,
    QfrTouchScope scope,
    Map<String, Object> payload,
  ) async {
    if (action == QfrTouchAction.scroll || allowGestures) {
      gestureCalls.add((action, Map<String, Object>.of(payload)));
      if (action == QfrTouchAction.scroll) {
        scrollPayloads.add(Map<String, Object>.of(payload));
      }
      final hold = holdScrollAck;
      if (hold != null) await hold.future;
      return (
        scope: scope,
        id: id,
        action: action,
        applied: true,
        editable: false,
        text: null,
      );
    }
    throw StateError('Unexpected operation');
  }
}

void main() {
  Future<void> mount(
    WidgetTester tester,
    ScopePort port, {
    double width = 240,
    ThemeMode theme = ThemeMode.light,
    GlobalKey? capture,
    String? fontFamily,
    void Function(Map<String, Object?> trace)? onTrace,
    void Function(Map<String, Object?> trace)? onPadTrace,
  }) async {
    final recorder = ui.PictureRecorder();
    final canvas = ui.Canvas(recorder);
    canvas.drawColor(const ui.Color(0xff283442), ui.BlendMode.src);
    if (capture != null) {
      canvas.scale(30);
      canvas.drawRect(
        const ui.Rect.fromLTWH(2, 2, 20, 12),
        ui.Paint()..color = const ui.Color(0xffdfe4eb),
      );
      canvas.drawRect(
        const ui.Rect.fromLTWH(2, 2, 20, 2),
        ui.Paint()..color = const ui.Color(0xff4b6478),
      );
      canvas.drawRect(
        const ui.Rect.fromLTWH(4, 6, 5, 6),
        ui.Paint()..color = const ui.Color(0xffb5c8d8),
      );
      canvas.drawRect(
        const ui.Rect.fromLTWH(10, 6, 10, 2),
        ui.Paint()..color = const ui.Color(0xff748b9e),
      );
      canvas.drawRect(
        const ui.Rect.fromLTWH(10, 10, 7, 2),
        ui.Paint()..color = const ui.Color(0xffa8bac8),
      );
    }
    final picture = recorder.endRecording();
    final image = capture == null
        ? picture.toImageSync(24, 16)
        : picture.toImageSync(720, 480);
    addTearDown(image.dispose);
    addTearDown(picture.dispose);
    final gate = QfrTouchGate(
      (
        account: Object(),
        generation: 1,
        device: 'fixture',
        binding: 1,
        access: 1,
        session: 'lab',
      ),
      port,
      () => true,
    );
    port.gate = gate;
    await tester.pumpWidget(
      MaterialApp(
        themeMode: theme,
        theme: ThemeData(fontFamily: fontFamily, brightness: Brightness.light),
        darkTheme: ThemeData(
          fontFamily: fontFamily,
          brightness: Brightness.dark,
        ),
        home: RepaintBoundary(
          key: capture,
          child: Scaffold(
            body: Center(
              child: SizedBox(
                width: width,
                child: QfrNativeTouchSurface(
                  key: ObjectKey(gate),
                  image: image,
                  gate: gate,
                  onTrace: onTrace,
                  onPadTrace: onPadTrace,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  testWidgets(
    'landscape keeps remote image proportional with space for controls',
    (tester) async {
      tester.view.physicalSize = const Size(800, 320);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final p = ScopePort({'clipboard:read-host', 'clipboard:write-host'});
      await mount(tester, p, width: 760);
      final frame = tester.getSize(
        find.byKey(const ValueKey('qfr-native-first-frame')),
      );
      expect(frame.height, lessThanOrEqualTo(192));
      expect(frame.width / frame.height, closeTo(1.5, 0.01));
      expect(find.text('粘贴到电脑').hitTestable(), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );

  final screenshots = Platform.environment['QFR_ANDROID_SCREENS'];
  if (screenshots != null) {
    for (final (name, size, theme) in [
      ('portrait-light', const Size(390, 660), ThemeMode.light),
      ('landscape-dark', const Size(800, 330), ThemeMode.dark),
    ]) {
      testWidgets('capture touched controls $name', (tester) async {
        tester.view.physicalSize = size;
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final fontPath = Platform.environment['QFR_ANDROID_FONT'];
        if (fontPath != null) {
          await tester.runAsync(() async {
            final bytes = await File(fontPath).readAsBytes();
            final loader = FontLoader('QfrFixtureCjk')
              ..addFont(Future.value(ByteData.sublistView(bytes)));
            await loader.load();
          });
        }
        final boundary = GlobalKey();
        final p = ScopePort({
          'input',
          'clipboard:read-host',
          'clipboard:write-host',
        });
        await mount(
          tester,
          p,
          width: size.width - 32,
          theme: theme,
          capture: boundary,
          fontFamily: fontPath == null ? null : 'QfrFixtureCjk',
        );
        await tester.pump();
        expect(tester.takeException(), isNull);
        final render =
            boundary.currentContext!.findRenderObject()!
                as RenderRepaintBoundary;
        await tester.runAsync(() async {
          final shot = await render.toImage();
          final ByteData? bytes = await shot.toByteData(
            format: ui.ImageByteFormat.png,
          );
          await File(
            '$screenshots/android-$name.png',
          ).writeAsBytes(bytes!.buffer.asUint8List());
          shot.dispose();
        });
        await tester.pumpWidget(const SizedBox());
      });
    }
  }

  testWidgets('clipboard-only view contracts the two scopes independently', (
    tester,
  ) async {
    final p = ScopePort({'clipboard:read-host', 'clipboard:write-host'});
    await mount(tester, p);
    expect(find.text('复制电脑文本'), findsOneWidget);
    expect(find.text('粘贴到电脑'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
    p.permissions.remove('clipboard:read-host');
    await tester.pump(const Duration(milliseconds: 251));
    expect(find.text('复制电脑文本'), findsNothing);
    expect(find.text('粘贴到电脑'), findsOneWidget);
    p.permissions.add('clipboard:read-host');
    p.permissions.remove('clipboard:write-host');
    await tester.pump(const Duration(milliseconds: 251));
    expect(find.text('复制电脑文本'), findsNothing);
    expect(find.text('粘贴到电脑'), findsNothing);
    expect(p.delivered, 0);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('input expiry retires gestures and the local input field', (
    tester,
  ) async {
    final p = ScopePort({'input', 'clipboard:write-host'});
    await mount(tester, p);
    GestureDetector gesture() => tester.widget<GestureDetector>(
      find.byWidgetPredicate(
        (w) => w is GestureDetector && w.child is RawImage,
      ),
    );
    Listener scrollListener() => tester.widget<Listener>(
      find.byKey(const ValueKey('qfr-native-scroll-listener')),
    );
    expect(scrollListener().onPointerDown, isNotNull);
    expect(scrollListener().onPointerMove, isNotNull);
    await tester.enterText(find.byType(TextField), 'fixture-local');
    p.permissions.remove('input');
    await tester.pump(const Duration(milliseconds: 251));
    expect(gesture().onTapUp, isNull);
    expect(gesture().onDoubleTapDown, isNull);
    expect(gesture().onLongPressStart, isNull);
    expect(scrollListener().onPointerDown, isNull);
    expect(scrollListener().onPointerMove, isNull);
    expect(find.byType(TextField), findsNothing);
    expect(find.text('粘贴到电脑'), findsOneWidget);
    expect(p.delivered, 0);
    await tester.pumpWidget(const SizedBox());
  });
  testWidgets('pending operation blocks local clipboard before platform API', (
    tester,
  ) async {
    final p = ScopePort({'input', 'clipboard:write-host'});
    await mount(tester, p);
    var reads = 0;
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.getData') reads++;
      return null;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
    );
    final hold = Completer<String>();
    p.pending = hold;
    final first = p.gate!.send(QfrTouchAction.key, {'text': 'fixture'});
    await tester.tap(find.text('粘贴到电脑'));
    await tester.pump();
    final during = reads;
    hold.complete('not-an-operation-id');
    await first;
    await tester.tap(find.text('粘贴到电脑'));
    await tester.pump();
    expect(during, 0);
    expect(reads, 1);
    await tester.pumpWidget(const SizedBox());
  });
  Future<void> delayedPaste(
    WidgetTester tester,
    Future<void> Function(ScopePort oldPort) duringRead, {
    required int expectedDeliveries,
  }) async {
    final old = ScopePort({'clipboard:write-host'});
    await mount(tester, old);
    final response = Completer<Object?>();
    int reads = 0;
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) {
      if (call.method != 'Clipboard.getData') return Future.value(null);
      reads++;
      return response.future;
    });
    addTearDown(
      () => messenger.setMockMethodCallHandler(SystemChannels.platform, null),
    );
    await tester.tap(find.text('粘贴到电脑'));
    await tester.pump();
    expect(reads, 1);
    await duringRead(old);
    response.complete({'text': 'fixture-only'});
    await tester.pump();
    await tester.pump();
    expect(old.delivered, expectedDeliveries);
    expect(reads, 1);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox());
  }

  testWidgets('withdrawn paste scope discards an outstanding clipboard read', (
    tester,
  ) async {
    await delayedPaste(tester, (old) async {
      old.permissions.remove('clipboard:write-host');
      await tester.pump(const Duration(milliseconds: 251));
      expect(find.text('粘贴到电脑'), findsNothing);
    }, expectedDeliveries: 0);
  });

  testWidgets('closed surface discards an outstanding clipboard read', (
    tester,
  ) async {
    await delayedPaste(tester, (_) async {
      await tester.pumpWidget(const SizedBox());
    }, expectedDeliveries: 0);
  });

  testWidgets('replacing the session cannot transfer previous clipboard read', (
    tester,
  ) async {
    final next = ScopePort({'clipboard:write-host'});
    await delayedPaste(tester, (_) async {
      await mount(tester, next);
      expect(find.text('粘贴到电脑'), findsOneWidget);
    }, expectedDeliveries: 0);
    expect(next.delivered, 0);
  });

  testWidgets(
    'two taps during a delayed allowed read result in one delivery attempt',
    (tester) async {
      await delayedPaste(tester, (_) async {
        await tester.tap(find.text('粘贴到电脑'));
        await tester.pump();
      }, expectedDeliveries: 1);
    },
  );

  testWidgets('raw pointer bridge follows slow small vertical slides before release', (
    tester,
  ) async {
    final p = ScopePort({'input'});
    final traces = <Map<String, Object?>>[];
    await mount(tester, p, onTrace: traces.add);
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    final gesture = await tester.startGesture(center);
    for (var i = 0; i < 18; i++) {
      await gesture.moveBy(const Offset(0, 1));
      await tester.pump(const Duration(milliseconds: 16));
    }
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    expect(traces, hasLength(1));
    expect(traces.single['firstMoveEmitMs'], isNotNull);
    expect(traces.single['axis'], 'y');
    expect(traces.single['scrollFails'], 0);
    final deltas = p.scrollPayloads
        .map((x) => x['delta'] as int)
        .toList();
    expect(deltas.fold<int>(0, (a, b) => a + b), -18);
    await gesture.up();
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('raw pointer bridge scrolls horizontally and sends axis x', (
    tester,
  ) async {
    final p = ScopePort({'input'});
    final traces = <Map<String, Object?>>[];
    await mount(tester, p, onTrace: traces.add);
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    final gesture = await tester.startGesture(center);
    for (var i = 0; i < 12; i++) {
      await gesture.moveBy(const Offset(-5, 0));
      await tester.pump(const Duration(milliseconds: 16));
    }
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    expect(traces.single['axis'], 'x');
    expect(p.scrollPayloads.isNotEmpty, isTrue);
    expect(p.scrollPayloads.every((x) => x['axis'] == 'x'), isTrue);
    expect(
      p.scrollPayloads.fold<int>(0, (a, b) => a + (b['delta'] as int)),
      60,
    );
    await gesture.up();
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('long press still sends right and never starts a scroll action', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    await mount(tester, p);
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    final gesture = await tester.startGesture(center);
    await tester.pump(const Duration(milliseconds: 600));
    await gesture.up();
    await tester.pump();
    expect(p.gestureActions, [QfrTouchAction.right]);
    expect(p.scrollPayloads, isEmpty);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('double tap survives the pointer bridge and does not scroll', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    await mount(tester, p);
    final target = find.byKey(const ValueKey('qfr-native-first-frame'));
    await tester.tap(target);
    await tester.pump(const Duration(milliseconds: 50));
    await tester.tap(target);
    await tester.pump(const Duration(milliseconds: 50));
    expect(p.gestureActions, contains(QfrTouchAction.doubleTap));
    expect(p.scrollPayloads, isEmpty);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('touchpad mode moves relatively with adjustable sensitivity', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    final traces = <Map<String, Object?>>[];
    await mount(tester, p, onPadTrace: traces.add);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    expect(find.text('触控板：开'), findsOneWidget);
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    final gesture = await tester.startGesture(center);
    for (var i = 0; i < 20; i++) {
      await gesture.moveBy(const Offset(2, 0));
      await tester.pump(const Duration(milliseconds: 16));
    }
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    expect(traces, hasLength(1));
    expect(traces.single['mode'], 'move');
    expect(traces.single['firstMoveEmitMs'], isNotNull);
    expect(
      p.gestureCalls
          .where((x) => x.$1 == QfrTouchAction.move)
          .fold<int>(0, (a, x) => a + (x.$2['dx'] as int)),
      40,
    );
    await gesture.up();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    final slider = tester.widget<Slider>(
      find.byKey(const ValueKey('qfr-touchpad-sensitivity')),
    );
    slider.onChanged!(2);
    await tester.pump();
    final before = p.gestureCalls.length;
    final second = await tester.startGesture(center);
    for (var i = 0; i < 10; i++) {
      await second.moveBy(const Offset(2, 1));
      await tester.pump(const Duration(milliseconds: 16));
    }
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    final moved = p.gestureCalls
        .skip(before)
        .where((x) => x.$1 == QfrTouchAction.move);
    expect(moved.fold<int>(0, (a, x) => a + (x.$2['dx'] as int)), 40);
    expect(moved.fold<int>(0, (a, x) => a + (x.$2['dy'] as int)), 20);
    await second.up();
    await tester.pump();
    tester
        .widget<Slider>(find.byKey(const ValueKey('qfr-touchpad-sensitivity')))
        .onChanged!(1);
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('touchpad tap, double tap and long-press right stay distinct', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    await mount(tester, p);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    await tester.tapAt(center);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pump();
    expect(p.gestureActions.where((x) => x == QfrTouchAction.click).length, 1);
    await tester.tapAt(center);
    await tester.pump(const Duration(milliseconds: 50));
    await tester.tapAt(center);
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pump();
    expect(
      p.gestureActions.where((x) => x == QfrTouchAction.doubleClick).length,
      1,
    );
    final hold = await tester.startGesture(center);
    await tester.pump(const Duration(milliseconds: 520));
    await hold.up();
    await tester.pump();
    expect(
      p.gestureActions.where((x) => x == QfrTouchAction.rightClick).length,
      1,
    );
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('touchpad two-finger scroll and two-finger tap right work', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    final traces = <Map<String, Object?>>[];
    await mount(tester, p, onPadTrace: traces.add);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    final a = await tester.startGesture(center + const Offset(-30, 0), pointer: 1);
    final b = await tester.startGesture(center + const Offset(30, 0), pointer: 2);
    await tester.pump();
    for (var i = 0; i < 12; i++) {
      await a.moveBy(const Offset(0, -2));
      await b.moveBy(const Offset(0, -2));
      await tester.pump(const Duration(milliseconds: 10));
    }
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    expect(traces, hasLength(1));
    expect(traces.single['mode'], 'twoScroll');
    expect(
      p.scrollPayloads.fold<int>(0, (a, x) => a + (x['delta'] as int)) > 0,
      isTrue,
    );
    await a.up();
    await b.up();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 70));
    final before = p.gestureActions.length;
    final c = await tester.startGesture(center + const Offset(-30, 0), pointer: 3);
    final d = await tester.startGesture(center + const Offset(30, 0), pointer: 4);
    await tester.pump(const Duration(milliseconds: 70));
    await c.up();
    await d.up();
    await tester.pump();
    expect(
      p.gestureActions
          .skip(before)
          .where((x) => x == QfrTouchAction.rightClick)
          .length,
      1,
    );
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('touchpad drag button holds and releases the left button', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    await mount(tester, p);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-drag')));
    await tester.pump();
    expect(find.text('拖拽：待命'), findsOneWidget);
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    final gesture = await tester.startGesture(center);
    await tester.pump(const Duration(milliseconds: 30));
    for (var i = 0; i < 10; i++) {
      await gesture.moveBy(const Offset(2, 0));
      await tester.pump(const Duration(milliseconds: 10));
    }
    await tester.pump();
    await gesture.up();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(p.gestureActions.first, QfrTouchAction.leftDown);
    expect(p.gestureActions.last, QfrTouchAction.leftUp);
    expect(
      p.gestureCalls
          .where((x) => x.$1 == QfrTouchAction.move)
          .fold<int>(0, (a, x) => a + (x.$2['dx'] as int)),
      20,
    );
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('touchpad mode and sensitivity survive widget reconnect', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    await mount(tester, p);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    final slider = tester.widget<Slider>(
      find.byKey(const ValueKey('qfr-touchpad-sensitivity')),
    );
    slider.onChanged!(2);
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
    await mount(tester, p);
    expect(find.text('触控板：开'), findsOneWidget);
    expect(
      tester
          .widget<Slider>(
            find.byKey(const ValueKey('qfr-touchpad-sensitivity')),
          )
          .value,
      2,
    );
    expect(find.text('拖拽：关'), findsOneWidget);
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    final before = p.gestureCalls.length;
    final gesture = await tester.startGesture(center);
    for (var i = 0; i < 8; i++) {
      await gesture.moveBy(const Offset(2, 0));
      await tester.pump(const Duration(milliseconds: 16));
    }
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    final moved = p.gestureCalls
        .skip(before)
        .where((x) => x.$1 == QfrTouchAction.move);
    expect(moved.fold<int>(0, (a, x) => a + (x.$2['dx'] as int)), 32);
    await gesture.up();
    await tester.pump();
    tester
        .widget<Slider>(find.byKey(const ValueKey('qfr-touchpad-sensitivity')))
        .onChanged!(1);
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('touchpad fast large slide keeps exact relative displacement before release', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    final traces = <Map<String, Object?>>[];
    await mount(tester, p, onPadTrace: traces.add);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    final gesture = await tester.startGesture(center);
    for (var i = 0; i < 16; i++) {
      await gesture.moveBy(const Offset(10, -8));
      await tester.pump(const Duration(milliseconds: 8));
    }
    for (var i = 0; i < 4; i++) {
      await tester.pump();
    }
    expect(traces, hasLength(1));
    final trace = traces.single;
    expect(trace['mode'], 'move');
    expect(trace['events'], containsPair('pointermove', 16));
    expect(trace['moveFails'], 0);
    expect(trace['sentDx'], 160);
    expect(trace['sentDy'], -128);
    expect(trace['ackedDx'], 160);
    expect(trace['ackedDy'], -128);
    expect((trace['moveRequests'] as int) > 0, isTrue);
    expect(trace['moveAcks'], trace['moveRequests']);
    final moved = p.gestureCalls.where((x) => x.$1 == QfrTouchAction.move);
    expect(moved.fold<int>(0, (a, x) => a + (x.$2['dx'] as int)), 160);
    expect(moved.fold<int>(0, (a, x) => a + (x.$2['dy'] as int)), -128);
    // ignore: avoid_print
    print('ANDROID_TOUCHPAD_FAST_LARGE $trace');
    await gesture.up();
    await tester.pump();
    expect(trace['pendingDx'], 0);
    expect(trace['pendingDy'], 0);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
    await tester.pump();
    await tester.pumpWidget(const SizedBox());
  });

  Future<Offset> mountPad(WidgetTester tester, ScopePort p) async {
    await mount(tester, p);
    if (find.text('触控板：关').evaluate().isNotEmpty) {
      await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
      await tester.pump();
    }
    return tester.getCenter(find.byKey(const ValueKey('qfr-native-first-frame')));
  }

  Future<void> leavePad(WidgetTester tester) async {
    if (find.text('触控板：开').evaluate().isNotEmpty) {
      await tester.tap(find.byKey(const ValueKey('qfr-touchpad-toggle')));
      await tester.pump();
    }
    await tester.pumpWidget(const SizedBox());
    // Allow DoubleTapGestureRecognizer's 40ms minimum tap timer to expire.
    await tester.pump(const Duration(milliseconds: 40));
  }

  testWidgets('busy gate wakes the newest movement immediately after ACK', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    final center = await mountPad(tester, p);
    final hold = p.holdScrollAck = Completer<void>();
    final key = p.gate!.send(QfrTouchAction.key, {'text': 'fixture'});
    await tester.pump();
    final finger = await tester.startGesture(center);
    await finger.moveBy(const Offset(8, 0));
    await finger.moveBy(const Offset(3, 0));
    await finger.up();
    await tester.pump();
    expect(p.gestureActions, [QfrTouchAction.key]);
    hold.complete();
    await tester.pump(); // no 16ms polling tick
    await key;
    expect(p.gestureActions, [QfrTouchAction.key, QfrTouchAction.move]);
    expect(p.gestureCalls.last.$2, {'dx': 11, 'dy': 0});
    await leavePad(tester);
  });

  testWidgets('superseded movement cannot leak pending deltas to a new finger', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    final center = await mountPad(tester, p);
    final hold = p.holdScrollAck = Completer<void>();
    final first = await tester.startGesture(center);
    await first.moveBy(const Offset(10, 0));
    await tester.pump();
    await first.moveBy(const Offset(60, 0));
    await first.up();
    final second = await tester.startGesture(center);
    await second.moveBy(const Offset(-9, 0));
    await second.up();
    await tester.pump();
    hold.complete();
    await tester.pump();
    expect(p.gestureCalls.map((call) => call.$2['dx']), [10, -9]);
    await leavePad(tester);
  });

  for (final cancelAt in ['leftDown', 'move']) {
    testWidgets('cancel during $cancelAt releases once after ACK', (
      tester,
    ) async {
      final p = ScopePort({'input'})..allowGestures = true;
      final center = await mountPad(tester, p);
      await tester.tap(find.byKey(const ValueKey('qfr-touchpad-drag')));
      await tester.pump();
      final hold = Completer<void>();
      if (cancelAt == 'leftDown') p.holdScrollAck = hold;
      final drag = await tester.startGesture(center);
      await tester.pump();
      if (cancelAt == 'move') {
        p.holdScrollAck = hold;
        await drag.moveBy(const Offset(10, 0));
        await tester.pump();
      }
      await drag.moveBy(const Offset(30, 0));
      await drag.cancel();
      await tester.pump();
      expect(p.gestureActions.last.name, cancelAt);
      hold.complete();
      await tester.pump();
      expect(p.gestureActions, [
        QfrTouchAction.leftDown,
        if (cancelAt == 'move') QfrTouchAction.move,
        QfrTouchAction.leftUp,
      ]);
      await leavePad(tester);
      expect(p.gestureActions.where((action) =>
          action == QfrTouchAction.leftUp), hasLength(1));
    });
  }

  testWidgets('a long drag hold never turns into a second right click', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    final center = await mountPad(tester, p);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-drag')));
    await tester.pump();
    final drag = await tester.startGesture(center);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 750));
    await drag.up();
    await tester.pump();
    expect(p.gestureActions, [
      QfrTouchAction.leftDown,
      QfrTouchAction.leftUp,
    ]);
    await leavePad(tester);
  });

  testWidgets('a lost press ACK drops queued motion and never repeats the press', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    final center = await mountPad(tester, p);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-drag')));
    await tester.pump();
    final hold = p.holdScrollAck = Completer<void>();
    final drag = await tester.startGesture(center);
    await tester.pump();
    await drag.moveBy(const Offset(10, 0));
    await tester.pump(const Duration(milliseconds: 4100));
    hold.complete();
    await tester.pump();
    await drag.up();
    await tester.pump();
    expect(find.text('宿主未确认'), findsOneWidget);
    expect(p.gestureActions, [
      QfrTouchAction.leftDown,
      QfrTouchAction.leftUp,
    ]);
    await leavePad(tester);
  });

  testWidgets('a cancelled drag cannot release through revoked authorization', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    final center = await mountPad(tester, p);
    await tester.tap(find.byKey(const ValueKey('qfr-touchpad-drag')));
    await tester.pump();
    final hold = p.holdScrollAck = Completer<void>();
    final drag = await tester.startGesture(center);
    await tester.pump();
    await drag.cancel();
    p.permissions.clear();
    hold.complete();
    await tester.pump();
    expect(p.gestureActions, [QfrTouchAction.leftDown]);
    await leavePad(tester);
  });

  testWidgets('touchpad click timeout is visible and a late ACK is ignored', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    final center = await mountPad(tester, p);
    final hold = p.holdScrollAck = Completer<void>();
    await tester.tapAt(center);
    await tester.pump(const Duration(milliseconds: 360));
    expect(p.gestureActions, [QfrTouchAction.click]);
    await tester.pump(const Duration(milliseconds: 4100));
    hold.complete();
    await tester.pump();
    expect(find.text('宿主未确认'), findsOneWidget);
    expect(p.gestureActions, [QfrTouchAction.click]);
    await leavePad(tester);
  });

  testWidgets('direct scroll timeout stops queued input until a new gesture', (
    tester,
  ) async {
    final p = ScopePort({'input'})..allowGestures = true;
    await mount(tester, p);
    final center = tester.getCenter(
      find.byKey(const ValueKey('qfr-native-first-frame')),
    );
    final hold = p.holdScrollAck = Completer<void>();
    final finger = await tester.startGesture(center);
    await finger.moveBy(const Offset(0, 15));
    await tester.pump();
    await finger.moveBy(const Offset(0, 30));
    await tester.pump(const Duration(milliseconds: 4100));
    hold.complete();
    await finger.moveBy(const Offset(0, 10));
    await finger.up();
    await tester.pump();
    expect(find.text('宿主未确认'), findsOneWidget);
    expect(p.gestureActions, [QfrTouchAction.scroll]);
    expect(p.scrollPayloads.single['delta'], -15);
    await tester.pumpWidget(const SizedBox());
  });
}
