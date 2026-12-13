import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/services/public_invite_activity.dart';
import 'package:qfremote/ui/me_page.dart';
import 'package:qfremote/ui/public_invite_panel.dart';
import 'package:qfremote/ui/theme.dart';
import '../fixtures/public_invite_http.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final cutoff = DateTime.parse('2030-01-02T00:00:00+08:00');
  late DateTime clock;
  late InviteHttp network;
  late PublicInviteReader reader;
  DateTime now() => clock;
  Future<PublicInviteActivity> read() =>
      reader.fetch(now: now, version: '3.0.0');
  setUp(() {
    clock = DateTime.utc(2029, 12, 31);
    reader = PublicInviteReader();
    network = InviteHttp();
    final old = HttpOverrides.current;
    HttpOverrides.global = network;
    addTearDown(() {
      reader.cancel();
      HttpOverrides.global = old;
      expect(network.other, isEmpty);
      expect(network.closed, network.opened);
    });
  });
  test('合同只读 GET、新客户端、不带身份、拒绝重定向与缓存', () async {
    network.queue('open');
    network.queue('not_launched');
    network.queue('ended');
    expect(await read(), PublicInviteActivity.open);
    expect(await read(), PublicInviteActivity.notLaunched);
    expect(await read(), PublicInviteActivity.ended);
    expect(network.opened, 3);
    for (final req in network.requests) {
      expect(req.uri.toString(), InviteHttp.exact);
      expect(req.sent, isTrue);
      expect(req.followRedirects, isFalse);
      expect(req.maxRedirects, 0);
      expect(req.persistentConnection, isFalse);
      expect(req.headers.fields, {
        'accept': 'application/json',
        'cache-control': 'no-cache, no-store',
        'x-qf-client-version': '3.0.0',
      });
    }
  });
  test('状态、入口、授权开关与截止日期必须一致，不解读个人信息', () {
    final open = inviteBody('open');
    for (final raw in [
      '{}',
      'not-json',
      '[]',
      'null',
      '<html>open</html>',
      inviteBody('ended', visible: true),
      inviteBody('not_launched', visible: true),
      inviteBody('open', visible: false),
      inviteBody('preview', visible: true),
      open.replaceFirst('"ok":true', '"ok":false'),
      open.replaceFirst('"entranceVisible":true', '"entranceVisible":1'),
      open.replaceFirst('2030-01-01', '2030-01-02'),
      open.replaceFirst(
        'automaticExtension":false',
        'automaticExtension":true',
      ),
      open.replaceFirst('automaticExtension', 'unknown'),
      '${" " * 16384}$open',
    ]) {
      expect(
        PublicInviteActivity.decode(utf8.encode(raw), now()),
        PublicInviteActivity.unavailable,
      );
    }
  });
  test('错误状态码、缓存回执、异源、错误类型、超长流均不开放', () async {
    for (final item in [
      for (final code in [204, 302, 401, 403, 404, 500, 503])
        InviteResponse('open', statusCode: code),
      InviteResponse('open', mime: 'text/html'),
      InviteResponse('open', age: '12'),
      InviteResponse('open', age: 'unknown'),
      InviteResponse('open', isRedirect: true),
      InviteResponse('open', contentLength: 16385),
      InviteResponse(
        'open',
        data: [List.filled(16383, 32), utf8.encode(inviteBody('open'))],
      ),
      InviteResponse(
        'open',
        data: [
          [255],
        ],
      ),
    ]) {
      network.responses.add(Future.value(item));
      expect(await read(), PublicInviteActivity.unavailable);
    }
    network.wrongUri = Uri.parse('https://example.invalid/growth/api/activity');
    network.queue('open');
    expect(await read(), PublicInviteActivity.unavailable);
    expect(network.requests.last.sent, isFalse);
  });
  test('北京时间包含 1 月 1 日最后一毫秒，1 月 2 日零时起不开请求', () async {
    clock = cutoff.subtract(const Duration(milliseconds: 1));
    network.queue('open');
    expect(await read(), PublicInviteActivity.open);
    clock = cutoff;
    expect(await read(), PublicInviteActivity.ended);
    expect(network.opened, 1);
    expect(PublicInviteActivity.endExclusive, cutoff);
  });

  const p = QfPalette(QfThemeMode.dark);
  Widget card({int epoch = 1}) => PublicInvitePanel(
    key: ValueKey(epoch),
    palette: p,
    now: now,
    version: '3.0.0',
  );
  Widget app({int epoch = 1, bool dead = false, bool visible = true}) =>
      MaterialApp(
        home: Scaffold(
          body: MePage(
            palette: p,
            currentVersion: '3.0.0',
            inAppShell: true,
            hasUpdate: false,
            updateVersion: null,
            rememberLine: '模拟状态',
            fallbackUser: null,
            fetchPoints: () async => null,
            onOpenSettings: () {},
            onCheckUpdate: () {},
            onAccountAction: () {},
            onLogout: () {},
            authDead: dead,
            publicInvite: visible ? card(epoch: epoch) : null,
          ),
        ),
      );
  Future<void> press(WidgetTester t, String label) async {
    final f = find.text(label);
    await t.ensureVisible(f);
    await t.pumpAndSettle();
    await t.tap(f);
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
  }

  Future<void> close(WidgetTester t) async {
    await t.pumpWidget(const SizedBox());
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
  }

  testWidgets('我的 → 公开状态 → 说明再核验；无领用入口、不渲染服务端任意文案', (t) async {
    network.queue('open');
    network.queue('open');
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text('查看活动说明'), findsOneWidget);
    expect(find.textContaining('不自动延期'), findsNothing);
    expect(network.requests, hasLength(1));
    await press(t, '查看活动说明');
    expect(network.requests, hasLength(2));
    expect(find.textContaining('不自动延期'), findsOneWidget);
    expect(find.textContaining('来自响应'), findsNothing);
    expect(find.text('查看活动说明'), findsNothing);
    await close(t);
  });
  testWidgets('二次核验关闭、未上线或不可用时不展开说明', (t) async {
    for (final result in ['not_launched', 'preview', 'ended']) {
      network.queue('open');
      network.queue(result);
      await t.pumpWidget(app());
      await t.pumpAndSettle();
      await press(t, '查看活动说明');
      expect(find.textContaining('不自动延期'), findsNothing);
      expect(find.text('查看活动说明'), findsNothing);
      expect(
        find.text(switch (result) {
          'not_launched' => '活动尚未开放。',
          'ended' => '活动已结束',
          _ => '暂时无法确认活动状态，请稍后重试。',
        }),
        findsOneWidget,
      );
      if (result == 'ended') expect(find.text('刷新活动状态'), findsNothing);
      await close(t);
    }
  });
  testWidgets('隐藏、会话过期无预取；换号和离页丢弃过期回执', (t) async {
    await t.pumpWidget(app(visible: false));
    await t.pumpAndSettle();
    await t.pumpWidget(app(dead: true));
    await t.pumpAndSettle();
    expect(network.opened, 0);
    final old = network.delay();
    network.queue('not_launched');
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text('正在核对活动状态…'), findsOneWidget);
    await t.pumpWidget(app(epoch: 2));
    await t.pumpAndSettle();
    old.complete(InviteResponse('open'));
    await t.pumpAndSettle();
    expect(find.text('活动尚未开放。'), findsOneWidget);
    final lateResult = network.delay();
    await press(t, '刷新活动状态');
    await close(t);
    lateResult.complete(InviteResponse('open'));
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
  });
  testWidgets('一分钟过期不轮询；刷新和前台恢复均重新核验', (t) async {
    network.queue('open');
    network.queue('open');
    network.queue('not_launched');
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    clock = clock.add(const Duration(minutes: 1));
    await t.pump(const Duration(minutes: 1));
    expect(find.text('查看活动说明'), findsNothing);
    expect(network.opened, 1);
    await press(t, '刷新活动状态');
    expect(network.opened, 2);
    // inactive 仍能提交帧，paused 则停止绘制。两段都不可自动请求。
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await t.pump();
    expect(find.text('查看活动说明'), findsNothing);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump(const Duration(minutes: 2));
    expect(network.opened, 2);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pumpAndSettle();
    expect(network.opened, 3);
    expect(find.text('活动尚未开放。'), findsOneWidget);
    await close(t);
  });
  testWidgets('重查途中跨过北京时间截止，升级为结束，不再开放或刷新', (t) async {
    clock = cutoff.subtract(const Duration(seconds: 4));
    network.queue('open');
    final old = network.delay();
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await press(t, '查看活动说明');
    clock = cutoff;
    await t.pump(const Duration(seconds: 4));
    old.complete(InviteResponse('open'));
    await t.pumpAndSettle();
    expect(find.text('活动已结束'), findsOneWidget);
    expect(find.text('查看活动说明'), findsNothing);
    expect(find.text('刷新活动状态'), findsNothing);
    await close(t);
  });
  testWidgets('320 宽、2 倍大字和横屏：说明与刷新按钮可达，无水平溢出', (t) async {
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    for (final size in [const Size(320, 620), const Size(736, 320)]) {
      t.view.physicalSize = size;
      network.queue('open');
      network.queue('open');
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: MediaQuery(
              data: MediaQueryData(
                size: size,
                textScaler: TextScaler.linear(2),
              ),
              child: SingleChildScrollView(
                child: Padding(
                  padding: const EdgeInsets.all(32),
                  child: card(),
                ),
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      await press(t, '查看活动说明');
      expect(find.textContaining('不自动延期'), findsOneWidget);
      expect(
        t.getSize(find.widgetWithText(TextButton, '刷新活动状态')).height,
        greaterThanOrEqualTo(48),
      );
      await close(t);
    }
  });
  testWidgets('慢响应到 15 秒立即回收，旧结果不能影响下一次刷新', (t) async {
    final delayed = network.delay();
    network.queue('not_launched');
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    expect(find.text('刷新活动状态'), findsNothing);
    await t.pump(const Duration(seconds: 15));
    await t.pumpAndSettle();
    expect(network.closed, 1);
    expect(find.text('暂时无法确认活动状态，请稍后重试。'), findsOneWidget);
    await press(t, '刷新活动状态');
    delayed.complete(InviteResponse('open'));
    await t.pumpAndSettle();
    expect(network.requests, hasLength(2));
    expect(find.text('活动尚未开放。'), findsOneWidget);
    expect(find.text('查看活动说明'), findsNothing);
    await close(t);
  });
  testWidgets('页面遮盖期间丢弃说明请求，返回重新读取，不能自动展开', (t) async {
    network.queue('open');
    final stale = network.delay();
    network.queue('open');
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await press(t, '查看活动说明');
    final nav = Navigator.of(t.element(find.byType(MePage)));
    nav.push(
      MaterialPageRoute<void>(
        builder: (_) => const Scaffold(body: Text('其他页面')),
      ),
    );
    await t.pumpAndSettle();
    expect(network.closed, 2);
    stale.complete(InviteResponse('open'));
    await t.pumpAndSettle();
    expect(network.opened, 2);
    nav.pop();
    await t.pumpAndSettle();
    expect(network.opened, 3);
    expect(find.text('查看活动说明'), findsOneWidget);
    expect(find.textContaining('不自动延期'), findsNothing);
    await close(t);
  });

  testWidgets('说明可收起且读屏能辨认展开状态，收起不取数、再次查看重新核对', (t) async {
    network.queue('open');
    network.queue('open');
    network.queue('not_launched');
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await t.ensureVisible(find.text('查看活动说明'));
    await t.pumpAndSettle();
    expect(
      t.getSemantics(find.text('查看活动说明')),
      isSemantics(
        isButton: true,
        hasTapAction: true,
        hasExpandedState: true,
        isExpanded: false,
      ),
    );
    await press(t, '查看活动说明');
    expect(
      t.getSemantics(find.text('收起活动说明')),
      isSemantics(
        isButton: true,
        hasTapAction: true,
        hasExpandedState: true,
        isExpanded: true,
      ),
    );
    await press(t, '收起活动说明');
    expect(find.textContaining('不自动延期'), findsNothing);
    expect(network.opened, 2);
    await press(t, '查看活动说明');
    expect(network.opened, 3);
    expect(find.text('活动尚未开放。'), findsOneWidget);
    expect(find.textContaining('不自动延期'), findsNothing);
    expect(find.text('收起活动说明'), findsNothing);
    await close(t);
  });

  testWidgets('说明核对中可撤销，立即关连接；迟到的开放回执不覆盖新结果', (t) async {
    network.queue('open');
    final pending = network.delay();
    network.queue('not_launched');
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await press(t, '查看活动说明');
    expect(find.text('正在核对活动状态…'), findsOneWidget);
    expect(find.text('刷新活动状态'), findsNothing);
    expect(find.textContaining('不自动延期'), findsNothing);
    await press(t, '取消核对');
    expect(network.closed, 2);
    expect(find.text('已取消核对，请刷新活动状态。'), findsOneWidget);
    expect(find.text('查看活动说明'), findsNothing);
    await press(t, '刷新活动状态');
    pending.complete(InviteResponse('open'));
    await t.pumpAndSettle();
    expect(find.text('活动尚未开放。'), findsOneWidget);
    expect(find.textContaining('不自动延期'), findsNothing);
    expect(network.opened, 3);
    await close(t);
  });

  testWidgets('核对中键盘焦点不跳到账号操作，回车可以原位展开与收起', (t) async {
    network.queue('open');
    final pending = network.delay();
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    final view = find.text('查看活动说明');
    await t.ensureVisible(view);
    final focus = Focus.of(t.element(view))..requestFocus();
    await t.pumpAndSettle();
    expect(focus.hasPrimaryFocus, isTrue);
    await t.sendKeyEvent(LogicalKeyboardKey.enter);
    await t.pumpAndSettle();
    expect(focus.hasPrimaryFocus, isTrue);
    expect(find.text('取消核对'), findsOneWidget);
    pending.complete(InviteResponse('open'));
    await t.pumpAndSettle();
    expect(focus.hasPrimaryFocus, isTrue);
    expect(find.textContaining('不自动延期'), findsOneWidget);
    await t.sendKeyEvent(LogicalKeyboardKey.enter);
    await t.pumpAndSettle();
    expect(focus.hasPrimaryFocus, isTrue);
    expect(find.textContaining('不自动延期'), findsNothing);
    expect(network.opened, 2);
    await close(t);
  });

  testWidgets('已展开说明过期后提示刷新，不轮询，停留到截止点也移除操作', (t) async {
    clock = cutoff.subtract(const Duration(seconds: 65));
    network.queue('open');
    network.queue('open');
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await press(t, '查看活动说明');
    clock = clock.add(const Duration(minutes: 1));
    await t.pump(const Duration(minutes: 1));
    expect(find.textContaining('不自动延期'), findsNothing);
    expect(find.text('上次核对结果已失效，请刷新活动状态。'), findsOneWidget);
    expect(find.text('刷新活动状态'), findsOneWidget);
    clock = cutoff;
    await t.pump(const Duration(seconds: 5));
    expect(find.text('活动已结束'), findsOneWidget);
    expect(find.text('刷新活动状态'), findsNothing);
    expect(network.opened, 2);
    await close(t);
  });

  testWidgets('取消首次核对后停留到截止点，迟到结果无法恢复入口', (t) async {
    clock = cutoff.subtract(const Duration(seconds: 6));
    final pending = network.delay();
    await t.pumpWidget(app());
    await t.pumpAndSettle();
    await press(t, '取消核对');
    expect(network.closed, 1);
    expect(find.text('刷新活动状态'), findsOneWidget);
    clock = cutoff;
    await t.pump(const Duration(seconds: 6));
    pending.complete(InviteResponse('open'));
    await t.pumpAndSettle();
    expect(find.text('活动已结束'), findsOneWidget);
    expect(find.text('刷新活动状态'), findsNothing);
    expect(network.opened, 1);
    await close(t);
  });
}
