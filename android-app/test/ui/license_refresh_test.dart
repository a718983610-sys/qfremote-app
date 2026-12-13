import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/license.dart';
import 'package:qfremote/services/points.dart';
import 'package:qfremote/ui/license_section.dart';
import 'package:qfremote/ui/me_page.dart';
import 'package:qfremote/ui/theme.dart';

const _palette = QfPalette(QfThemeMode.dark);
const _me = LicenseMe(planName: '原套餐', displayStatus: '正常');
const _pending = MyLicenseKey(
  keyId: 'fixture-id',
  masked: 'ABCDE-•••••-•••••-•••••-FGHIJ',
  planName: '7 天套餐',
  sourceLabel: '测试',
  canRedeem: true,
);
const _success = LicenseOpResult(ok: true, msg: '已确认兑换');

Never _deny() => throw StateError('No external actions');

Widget _page({
  required Future<List<MyLicenseKey>?> Function() keys,
  Future<LicenseMe?> Function()? read,
  Future<LicenseOpResult?> Function(String)? byId,
  Future<LicenseOpResult?> Function(String)? redeem,
  bool dead = false,
}) => MaterialApp(
  theme: QfTheme.dark(),
  builder: (context, child) => MediaQuery(
    data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(2)),
    child: child!,
  ),
  home: Scaffold(
    body: MePage(
      inAppShell: true,
      palette: _palette,
      currentVersion: '3.0.0',
      hasUpdate: false,
      updateVersion: null,
      rememberLine: '本地测试',
      fallbackUser: '测试用户',
      fetchPoints: () async =>
          const PointsInfo(points: 1, daysUsed: 1, displayText: null),
      onOpenSettings: _deny,
      onCheckUpdate: _deny,
      onAccountAction: _deny,
      onLogout: _deny,
      licenseSection: LicenseSection(
        palette: _palette,
        authDead: dead,
        fetchLicense: read ?? () async => _me,
        fetchMyKeys: keys,
        onRedeemId: byId ?? (_) async => _deny(),
        onRedeem: redeem ?? (_) async => _deny(),
        onBind: (_) async => _deny(),
        onClaim: (_) async => _deny(),
        onPurchase: _deny,
        onStatusQuery: _deny,
      ),
    ),
  ),
);

Future<void> _open(WidgetTester t, Widget page) async {
  t.view.physicalSize = const Size(320, 640);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  await t.pumpWidget(page);
  await t.pumpAndSettle();
  await t.scrollUntilVisible(
    find.text('付费与激活'),
    160,
    scrollable: find.byType(Scrollable).first,
  );
  await t.pumpAndSettle();
}

Future<void> _tap(WidgetTester t, String text) async {
  final label = find.text(text);
  await t.ensureVisible(label);
  await t.pumpAndSettle();
  await t.tap(label);
  await t.pumpAndSettle();
}

void main() {
  testWidgets('我的：一键兑换成功后列表读取失败，撤旧条目，重试只读不重发', (t) async {
    var reads = 0;
    var writes = 0;
    await _open(
      t,
      _page(
        keys: () async => switch (++reads) {
          1 => [_pending],
          2 => null,
          _ => [],
        },
        byId: (id) async {
          writes++;
          expect(id, _pending.keyId);
          return _success;
        },
      ),
    );
    await _tap(t, '一键兑换');
    expect(find.text('已确认兑换'), findsOneWidget);
    expect(find.text('一键兑换'), findsNothing);
    expect(find.textContaining('ABCDE-'), findsNothing);
    expect(find.text('原套餐'), findsOneWidget);
    expect(find.text('待兑换密钥读取失败。'), findsOneWidget);
    await _tap(t, '重试读取列表');
    expect(find.text('待兑换密钥读取失败。'), findsNothing);
    expect(find.text('暂无待兑换密钥。'), findsOneWidget);
    expect(reads, 3);
    expect(writes, 1);
    expect(t.takeException(), isNull);
  });

  testWidgets('我的：刷新中和读取失败均不复用旧套餐或诊断，重试显示新快照', (t) async {
    var reads = 0;
    final next = Completer<LicenseMe?>();
    await _open(
      t,
      _page(
        read: () async => switch (++reads) {
          1 => _me,
          2 => await next.future,
          _ => const LicenseMe(planName: '新套餐'),
        },
        keys: () async => reads == 1 ? [_pending] : [],
        byId: (_) async => _success,
      ),
    );
    await _tap(t, '一键兑换');
    await t.scrollUntilVisible(
      find.text('付费与激活'),
      -200,
      scrollable: find.byType(Scrollable).first,
    );
    await t.pumpAndSettle();
    expect(reads, 2);
    expect(find.text('正在读取许可信息…'), findsOneWidget);
    expect(find.text('一键兑换'), findsNothing);
    expect(find.text('原套餐'), findsNothing);
    next.complete(null);
    await t.pumpAndSettle();
    expect(find.text('原套餐'), findsNothing);
    expect(find.text('排障与硬件信息'), findsNothing);
    expect(find.text('许可信息读取失败，点重试。'), findsOneWidget);
    await _tap(t, '重试');
    expect(find.text('新套餐'), findsOneWidget);
    expect(find.text('许可信息读取失败，点重试。'), findsNothing);
  });

  testWidgets('我的：登录过期撤下旧列表，恢复后不接收旧一键兑换回执', (t) async {
    final delayed = Completer<LicenseOpResult?>();
    var reads = 0;
    Widget view(bool dead) => _page(
      dead: dead,
      read: () async => ++reads == 1 ? _me : const LicenseMe(planName: '新套餐'),
      keys: () async => reads == 1 ? [_pending] : [],
      byId: (_) => delayed.future,
    );
    await _open(t, view(false));
    await _tap(t, '一键兑换');
    await t.ensureVisible(find.text('原套餐'));
    await t.pumpAndSettle();
    await t.pumpWidget(view(true));
    await t.pumpAndSettle();
    expect(find.text('登录已过期，请重新登录'), findsOneWidget);
    expect(find.textContaining('ABCDE-'), findsNothing);
    expect(find.text('兑换KEY'), findsNothing);
    await t.pumpWidget(view(false));
    await t.pumpAndSettle();
    delayed.complete(_success);
    await t.pumpAndSettle();
    expect(reads, 2);
    expect(find.text('新套餐'), findsOneWidget);
    expect(find.text('已确认兑换'), findsNothing);
    expect(find.text('一键兑换'), findsNothing);
  });

  testWidgets('我的：待兑换列表异常单独重试，窄屏双倍字号按钮可达', (t) async {
    var reads = 0;
    var lists = 0;
    await _open(
      t,
      _page(
        read: () async {
          reads++;
          return _me;
        },
        keys: () async {
          if (++lists == 1) throw StateError('fixture');
          return [_pending];
        },
      ),
    );
    expect(find.text('原套餐'), findsOneWidget);
    expect(find.text('暂无待兑换密钥。'), findsNothing);
    final retry = find.ancestor(
      of: find.text('重试读取列表'),
      matching: find.byType(QfButtonTapTarget),
    );
    expect(t.getSize(retry).height, greaterThanOrEqualTo(44));
    await _tap(t, '重试读取列表');
    expect(reads, 1);
    expect(lists, 2);
    expect(find.text('一键兑换'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('我的：一键兑换与粘贴兑换不并发，异常释放按钮并可手动重试', (t) async {
    final delayed = Completer<LicenseOpResult?>();
    var writes = 0;
    await _open(
      t,
      _page(
        keys: () async => [_pending],
        byId: (_) async => ++writes == 1
            ? await delayed.future
            : const LicenseOpResult(ok: false, msg: '请核对'),
      ),
    );
    await _tap(t, '一键兑换');
    expect(
      t.widget<FilledButton>(find.widgetWithText(FilledButton, '兑换')).onPressed,
      isNull,
    );
    delayed.completeError(StateError('fixture'));
    await t.pumpAndSettle();
    expect(find.text('网络异常，请稍后再试。'), findsOneWidget);
    await _tap(t, '一键兑换');
    expect(writes, 2);
    expect(find.text('请核对'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('我的：粘贴兑换成功只清已提交的内容，不覆盖用户刚修改的草稿', (t) async {
    const submitted = 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE';
    const draft = 'FFFFF-GGGGG-HHHHH-IIIII-JJJJJ';
    final delayed = Completer<LicenseOpResult?>();
    final writes = <String>[];
    await _open(
      t,
      _page(
        keys: () async => [_pending],
        redeem: (value) {
          writes.add(value);
          return delayed.future;
        },
      ),
    );
    final input = find.byType(TextField).last;
    await t.ensureVisible(input);
    await t.enterText(input, submitted);
    await _tap(t, '兑换');
    expect(
      t
          .widget<FilledButton>(find.widgetWithText(FilledButton, '一键兑换'))
          .onPressed,
      isNull,
    );
    await t.enterText(input, draft);
    delayed.complete(_success);
    await t.pumpAndSettle();
    expect(writes, [submitted]);
    expect(t.widget<TextField>(input).controller!.text, draft);
    expect(find.text('已确认兑换'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
