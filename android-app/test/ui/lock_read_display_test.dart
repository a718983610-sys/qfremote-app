import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/services/lock_client.dart';
import 'package:qfremote/ui/lock.dart';
import 'package:qfremote/ui/theme.dart';

class _ReadOnly extends LockClient {
  _ReadOnly(this.rows) : super(mock: true);
  final List<Map<String, dynamic>> rows;

  @override
  Future<List<LockDevice>> listDevices() async =>
      rows.map(LockDevice.fromJson).toList();

  @override
  Future<void> enable(String id, String password) async =>
      throw StateError('read-only fixture');

  @override
  Future<void> disable(String id) async => throw StateError('read-only fixture');

  @override
  Future<void> reset(String id, String loginPassword, String newPassword) async =>
      throw StateError('read-only fixture');
}

Map<String, dynamic> _row(
  String name, {
  Object? locked = false,
  String? state,
}) {
  final row = <String, dynamic>{
    'id': name,
    'name': name,
    'owner': true,
    'component': true,
    'locked': locked,
  };
  if (state != null) row['lockState'] = state;
  return row;
}

Future<void> _render(WidgetTester tester, List<Map<String, dynamic>> rows) async {
  await tester.pumpWidget(
    MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(disableAnimations: true),
        child: child!,
      ),
      home: LockPage(
        palette: QfPalette(QfThemeMode.light),
        onNeedLogin: () {},
        client: _ReadOnly(rows),
      ),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  for (final state in ['UNKNOWN', 'LOCKING', 'UNLOCKING', 'RECOVERY_REQUIRED', 'LOCKED']) {
    testWidgets('不能以 false 冒充已确认未锁定：$state', (tester) async {
      await _render(tester, [_row('本机', state: state)]);
      expect(find.text('本机'), findsOneWidget);
      expect(find.text('隐私锁状态未确认'), findsOneWidget);
      expect(find.text('未锁定'), findsNothing);
      expect(find.byType(Switch), findsNothing);
    });
  }

  testWidgets('旧契约非布尔不能冒充未锁定', (tester) async {
    await _render(tester, [_row('本机', locked: 'false')]);
    expect(find.text('隐私锁状态未确认'), findsOneWidget);
    expect(find.byType(Switch), findsNothing);
  });

  testWidgets('保留已确认的新状态和真布尔旧状态', (tester) async {
    await _render(tester, [
      _row('旧设备'),
      _row('新设备', locked: true, state: 'LOCKED'),
    ]);
    expect(find.text('隐私锁状态未确认'), findsNothing);
    expect(tester.widgetList<Switch>(find.byType(Switch)).map((w) => w.value),
      orderedEquals([false, true]));
  });
}
