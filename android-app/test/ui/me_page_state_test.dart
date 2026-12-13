import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/update_policy.dart';
import 'package:qfremote/services/points.dart';
import 'package:qfremote/ui/me_page.dart';
import 'package:qfremote/ui/theme.dart';

Widget _page({
  Future<PointsInfo?> Function()? points,
  Future<List<LeaKeyInfo>?> Function()? keys,
  AboutUpdateResult? update,
  bool expired = false,
  String? user,
}) => MaterialApp(
  home: Scaffold(
    body: MePage(
      inAppShell: true,
      palette: const QfPalette(QfThemeMode.light),
      currentVersion: '3.0.0',
      hasUpdate: false,
      updateVersion: null,
      updateResult: update,
      rememberLine: '',
      fallbackUser: user,
      fetchPoints: points ?? () async => null,
      fetchLeaKeys: keys,
      authDead: expired,
      onCheckUpdate: () {},
      onAccountAction: () {},
      onLogout: () {},
      onOpenSettings: () {},
    ),
  ),
);

void main() {
  test('积分和设备错误包不能被当作余额或空设备', () {
    for (final body in ['{"points":8}', '{"ok":false,"points":9}', '{}']) {
      expect(
        () => PointsInfo.parse(body, requireSuccess: true),
        throwsFormatException,
      );
    }
    expect(
      PointsInfo.parse('{"ok":true,"points":0}', requireSuccess: true).points,
      0,
    );
    for (final body in [
      '{}',
      '{"ok":false,"keys":[]}',
      '{"ok":true,"keys":null}',
      '{"ok":true,"keys":[{}]}',
    ]) {
      expect(() => LeaKeyInfo.parseList(body), throwsFormatException);
    }
    expect(LeaKeyInfo.parseList('{"ok":true,"keys":[]}'), isEmpty);
  });

  testWidgets('加载、接口异常不伪装为零值，其他栏目仍可读取', (t) async {
    final result = Completer<PointsInfo?>();
    await t.pumpWidget(
      _page(points: () => result.future, keys: () async => []),
    );
    expect(find.text('读取中…'), findsNWidgets(2));
    result.completeError(StateError('backend diagnostic'));
    await t.pumpAndSettle();
    expect(find.text('暂不可用'), findsNWidgets(2));
    expect(find.text('已登录'), findsNothing);
    await t.scrollUntilVisible(find.text('暂无已链接的设备'), 200);
    expect(t.takeException(), isNull);
  });

  testWidgets('过期和换账号使旧回包失效，真实零值仍显示', (t) async {
    final old = Completer<PointsInfo?>();
    await t.pumpWidget(_page(user: '旧账号', points: () => old.future));
    await t.pumpWidget(_page(expired: true, user: '旧账号'));
    expect(find.text('登录已过期，请重新登录'), findsOneWidget);
    expect(find.text('旧账号'), findsNothing);
    await t.pumpWidget(
      _page(
        user: '新账号',
        points: () async =>
            const PointsInfo(displayText: null, points: 0, daysUsed: 0),
      ),
    );
    await t.pumpAndSettle();
    old.complete(const PointsInfo(displayText: null, points: 999, user: '旧账号'));
    await t.pumpAndSettle();
    expect(find.text('新账号'), findsOneWidget);
    expect(find.text('0 分'), findsOneWidget);
    expect(find.text('旧账号'), findsNothing);
    expect(find.text('999 分'), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('我的：只在确认为最新时显示最新版', (t) async {
    for (final result in [
      null,
      AboutUpdateResult.failed(),
      AboutUpdateResult.manifestIncomplete(),
      AboutUpdateResult.upToDate(),
    ]) {
      await t.pumpWidget(_page(update: result));
      await t.pumpAndSettle();
      final label = result == null ? '更新状态尚未确认' : updateCheckText(result);
      await t.scrollUntilVisible(find.text(label), 160);
      expect(find.text(label), findsOneWidget);
      if (result?.status != AboutUpdateStatus.upToDate) {
        expect(find.text('已经是最新版'), findsNothing);
      }
      expect(t.takeException(), isNull);
    }
  });
}
