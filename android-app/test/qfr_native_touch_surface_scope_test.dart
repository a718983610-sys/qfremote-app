import 'dart:async';
import 'dart:io';
import 'dart:typed_data';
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
        if (fontPath != null)
          await tester.runAsync(() async {
            final bytes = await File(fontPath).readAsBytes();
            final loader = FontLoader('QfrFixtureCjk')
              ..addFont(Future.value(ByteData.sublistView(bytes)));
            await loader.load();
          });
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
    expect(p.scrollPayloads.length > 0, isTrue);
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
}
