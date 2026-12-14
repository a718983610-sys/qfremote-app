import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/license.dart';
import 'package:qfremote/ui/license_gate.dart';
import 'package:qfremote/ui/theme.dart';

// Synthetic format-only input; all callbacks below stay in this widget harness.
final _draft = List.filled(5, 'TEST0').join('-');
const _done = LicenseOpResult(ok: true, msg: '当前结果已确认');
const _unknown = '领取结果暂未确认，请先重新检查状态。';
Finder get _field => find.byType(TextField);
Finder get _submit => find.text('领取密钥');

class _Fixture {
  String account = '演示甲';
  String code = 'G1';
  bool enabled = true;
  int epoch = 1;
  bool dark = false;
  int calls = 0;
  int rechecks = 0;
  int appeals = 0;
  int support = 0;
  Future<LicenseOpResult?> Function() response = () async => _done;
  late StateSetter update;
  GateCopy get copy =>
      gateCopyFor(LicenseDecision(allow: false, enforce: true, code: code))!;

  Future<void> mount(
    WidgetTester t, {
    Size size = const Size(390, 870),
    double scale = 1,
  }) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = size;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      MaterialApp(
        theme: dark ? QfTheme.dark() : QfTheme.light(),
        home: StatefulBuilder(
          builder: (context, set) {
            update = set;
            final presentation = copy;
            return MediaQuery(
              data: MediaQuery.of(
                context,
              ).copyWith(textScaler: TextScaler.linear(scale)),
              child: LicenseGatePage(
                key: ValueKey(epoch),
                username: account,
                palette: QfPalette(dark ? QfThemeMode.dark : QfThemeMode.light),
                decisionCode: code,
                copy: presentation,
                onClaim: enabled && presentation.hasClaimBox
                    ? (input) {
                        calls++;
                        return response();
                      }
                    : null,
                onRecheck: () => rechecks++,
                onPurchase: () => fail('no purchase'),
                onLogout: () => fail('no logout'),
                onSupport: () => support++,
                onAppeal: () => appeals++,
              ),
            );
          },
        ),
      ),
    );
    await t.pumpAndSettle();
  }
}

Future<void> _tap(WidgetTester t, Finder finder) async {
  if (!finder.tryEvaluate()) {
    await t.scrollUntilVisible(
      finder,
      150,
      scrollable: find.byType(Scrollable).first,
    );
  }
  await t.ensureVisible(finder);
  await t.pumpAndSettle();
  await t.tap(finder);
  await t.pumpAndSettle();
}

Future<void> _send(WidgetTester t, [String? draft]) async {
  await _tap(t, _field);
  await t.enterText(_field, draft ?? _draft);
  await _tap(t, _submit);
}

void main() {
  for (final code in [
    'BAN_PERM',
    'BAN_UNTIL',
    'DEVICE_BANNED',
    'DEVICE_REVIEW',
  ]) {
    testWidgets('$code：窄屏与两倍字号仍有带边框的标题播报，入口不串类', (t) async {
      final f = _Fixture()
        ..code = code
        ..dark = code == 'BAN_UNTIL' || code == 'DEVICE_REVIEW';
      await f.mount(t, size: const Size(286, 410), scale: 2);
      final palette = QfPalette(f.dark ? QfThemeMode.dark : QfThemeMode.light);
      final title = find.text(f.copy.title);
      expect(t.widget<Text>(title).style!.color, palette.danger);
      expect(
        find.ancestor(
          of: title,
          matching: find.byWidgetPredicate(
            (w) =>
                w is Semantics &&
                w.properties.liveRegion == true &&
                w.properties.header == true,
          ),
        ),
        findsOneWidget,
      );
      expect(
        find.ancestor(
          of: title,
          matching: find.byWidgetPredicate(
            (w) =>
                w is DecoratedBox &&
                w.decoration is BoxDecoration &&
                ((w.decoration as BoxDecoration).border as Border?)
                        ?.top
                        .color ==
                    palette.danger,
          ),
        ),
        findsOneWidget,
      );
      expect(t.getRect(title).right, lessThanOrEqualTo(286));
      expect(find.text(code), findsOneWidget);
      expect(_field, findsNothing);
      if (code != 'DEVICE_REVIEW') await _tap(t, find.text('提交申诉'));
      await _tap(t, find.text('咨询智能客服'));
      expect(f.appeals, code == 'DEVICE_REVIEW' ? 0 : 1);
      expect(f.support, 1);
      expect(find.text('前往购买'), findsNothing);
      expect(
        find.text('提交申诉'),
        code == 'DEVICE_REVIEW' ? findsNothing : findsOneWidget,
      );
      expect(t.takeException(), isNull);
    });
  }

  testWidgets('普通引导不冒充处罚，格式反馈修正后消失，正常领取仅复查一次', (t) async {
    final f = _Fixture();
    await f.mount(t);
    expect(
      t.widget<Text>(find.text(f.copy.title)).style!.color,
      const QfPalette(QfThemeMode.light).onCard,
    );
    await _send(t, 'DEMO');
    expect(find.textContaining('密钥格式不正确'), findsOneWidget);
    expect(f.calls, 0);
    await t.enterText(_field, _draft);
    await t.pump();
    expect(find.textContaining('密钥格式不正确'), findsNothing);
    await _tap(t, _submit);
    expect(f.calls, 1);
    expect(f.rechecks, 1);
    expect(find.text(_done.msg), findsOneWidget);
    expect(t.widget<TextField>(_field).controller!.text, isEmpty);
  });

  testWidgets('同账号重建不丢输入，等待时不重复提交；换账号后旧结果不能清除新输入或复查', (t) async {
    final wait = Completer<LicenseOpResult?>();
    final f = _Fixture()..response = () => wait.future;
    await f.mount(t);
    await _send(t);
    f.update(() => f.dark = true);
    await t.pumpAndSettle();
    expect(t.widget<TextField>(_field).controller!.text, _draft);
    expect(t.widget<TextField>(_field).readOnly, isTrue);
    await _tap(t, find.text('正在领取…'));
    expect(f.calls, 1);
    f.update(() => f.account = '演示乙');
    await t.pumpAndSettle();
    expect(t.widget<TextField>(_field).controller!.text, isEmpty);
    expect(_submit, findsOneWidget);
    await t.enterText(_field, 'OTHER');
    wait.complete(_done);
    await t.pumpAndSettle();
    expect(t.widget<TextField>(_field).controller!.text, 'OTHER');
    expect(f.rechecks, 0);
    expect(find.text(_done.msg), findsNothing);
  });

  testWidgets('进入冻结再回到同一引导页，滚回状态标题，旧结果不跨页', (t) async {
    final wait = Completer<LicenseOpResult?>();
    final f = _Fixture()..response = () => wait.future;
    await f.mount(t, size: const Size(310, 400));
    await _send(t);
    f.update(() => f.code = 'BAN_UNTIL');
    await t.pumpAndSettle();
    expect(t.getRect(find.text(f.copy.title)).top, greaterThanOrEqualTo(0));
    expect(_field, findsNothing);
    f.update(() => f.code = 'G1');
    await t.pumpAndSettle();
    wait.complete(_done);
    await t.pumpAndSettle();
    expect(f.rechecks, 0);
    expect(find.text(_done.msg), findsNothing);
    await _tap(t, _field);
    expect(t.widget<TextField>(_field).controller!.text, isEmpty);
  });

  testWidgets('移除领取入口再恢复，旧草稿和旧请求不能带回；重新登录不继承旧请求', (t) async {
    final f = _Fixture();
    await f.mount(t);
    for (final nextEpoch in [false, true]) {
      final wait = Completer<LicenseOpResult?>();
      f.response = () => wait.future;
      await _send(t);
      if (nextEpoch) {
        f.update(() => f.epoch++);
      } else {
        f.update(() => f.enabled = false);
        await t.pumpAndSettle();
        expect(_field, findsNothing);
        f.update(() => f.enabled = true);
      }
      await t.pumpAndSettle();
      wait.complete(_done);
      await t.pumpAndSettle();
      expect(f.rechecks, 0);
      expect(t.widget<TextField>(_field).controller!.text, isEmpty);
      expect(find.text(_done.msg), findsNothing);
    }
  });

  testWidgets('旧账号迟到响应不能恢复当前按钮或覆盖当前结果', (t) async {
    final first = Completer<LicenseOpResult?>();
    final second = Completer<LicenseOpResult?>();
    final f = _Fixture()..response = () => first.future;
    await f.mount(t);
    await _send(t);
    f.update(() {
      f.account = '演示乙';
      f.response = () => second.future;
    });
    await t.pumpAndSettle();
    await _send(t);
    first.complete(_done);
    await t.pumpAndSettle();
    expect(find.text('正在领取…'), findsOneWidget);
    expect(find.text(_done.msg), findsNothing);
    expect(f.rechecks, 0);
    expect(f.calls, 2);
    second.complete(const LicenseOpResult(ok: false, msg: '已核实拒绝。'));
    await t.pumpAndSettle();
    expect(find.text('已核实拒绝。'), findsOneWidget);
    expect(_submit, findsOneWidget);
    expect(f.rechecks, 0);
  });

  for (final issue in ['throw', 'null', 'timeout']) {
    testWidgets('$issue：无有效回执不显示成功，保留草稿，能手动复查且不自动重试', (t) async {
      final wait = Completer<LicenseOpResult?>();
      final f = _Fixture()
        ..response = () => switch (issue) {
          'throw' => throw StateError('internal-only'),
          'null' => Future.value(null),
          _ => wait.future,
        };
      await f.mount(t);
      await _send(t);
      if (issue == 'timeout') {
        await t.pump(const Duration(seconds: 31));
        await t.pumpAndSettle();
        wait.complete(_done);
        await t.pumpAndSettle();
      }
      expect(t.takeException(), isNull);
      expect(find.text(_unknown), findsOneWidget);
      expect(find.textContaining('internal-only'), findsNothing);
      expect(find.text(_done.msg), findsNothing);
      expect(
        find.ancestor(
          of: find.text(_unknown),
          matching: find.byWidgetPredicate(
            (w) => w is Semantics && w.properties.liveRegion == true,
          ),
        ),
        findsOneWidget,
      );
      expect(_submit, findsOneWidget);
      expect(t.widget<TextField>(_field).controller!.text, _draft);
      expect(f.rechecks, 0);
      await _tap(t, find.text('重新检查状态'));
      expect(f.rechecks, 1);
      expect(f.calls, 1);
    });
  }

  testWidgets('明确拒绝保留正式提示和输入，不触发复查', (t) async {
    final f = _Fixture()
      ..response = () async => const LicenseOpResult(ok: false, msg: '此项无法领取。');
    await f.mount(t);
    await _send(t);
    expect(find.text('此项无法领取。'), findsOneWidget);
    expect(t.widget<TextField>(_field).controller!.text, _draft);
    expect(f.calls, 1);
    expect(f.rechecks, 0);
  });
}
