import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/services/lock_client.dart';
import 'package:qfremote/ui/lock.dart';
import 'package:qfremote/ui/theme.dart';

Map<String, dynamic> _body({
  List<Object?> devices = const [],
  bool partial = false,
  int pending = 0,
}) => <String, dynamic>{'devices': devices, 'partial': partial, 'pending': pending};

const _confirmedRow = <String, dynamic>{
  'id': 'fixture-only',
  'name': '已读到的设备',
  'owner': false,
  'locked': false,
  'component': true,
};

class _ReadOnly extends LockClient {
  _ReadOnly(this.responses) : super(mock: true);
  final List<Map<String, dynamic>> responses;
  final List<bool> forces = [];

  @override
  Future<LockDeviceSnapshot> listDeviceSnapshot({bool force = false}) async {
    forces.add(force);
    return LockDeviceSnapshot.fromJson(responses.removeAt(0));
  }

  @override
  Future<List<LockDevice>> listDevices() async =>
      (await listDeviceSnapshot()).devices;
}

Future<void> _open(WidgetTester tester, _ReadOnly client) async {
  await tester.pumpWidget(MaterialApp(
    builder: (context, child) => MediaQuery(
      data: MediaQuery.of(context).copyWith(disableAnimations: true),
      child: child!,
    ),
    home: LockPage(
      palette: QfPalette(QfThemeMode.light),
      onNeedLogin: () {},
      client: client,
    ),
  ));
  await tester.pumpAndSettle();
}

void main() {
  test('只有准确的 false/0 和可读清单能确认完整', () {
    expect(LockDeviceSnapshot.fromJson(_body()).isComplete, isTrue);
    final cases = <Map<String, dynamic>>[
      {'devices': []},
      {'devices': [], 'partial': 'false', 'pending': 0},
      {'devices': [], 'partial': false, 'pending': '0'},
      _body(partial: true),
      _body(pending: 2),
      _body(pending: -1),
      _body(devices: [null, {'name': '无设备编号'}]),
    ];
    for (final json in cases) {
      final snapshot = LockDeviceSnapshot.fromJson(json);
      expect(snapshot.isComplete, isFalse, reason: json.toString());
      expect(snapshot.knownPendingCount, isNull);
    }
    final partial = LockDeviceSnapshot.fromJson(
      _body(devices: [_confirmedRow], partial: true, pending: 2),
    );
    expect(partial.isComplete, isFalse);
    expect(partial.devices.single.name, '已读到的设备');
    expect(partial.knownPendingCount, 2);
  });

  testWidgets('部分清单为空时不显示真空态，重读完整后可以显示真空态', (tester) async {
    final client = _ReadOnly([_body(partial: true, pending: 3), _body()]);
    await _open(tester, client);
    expect(find.text('设备列表尚未确认'), findsOneWidget);
    expect(find.text('还有 3 台设备待确认。'), findsOneWidget);
    expect(find.text('暂无可管理的设备'), findsNothing);
    await tester.tap(find.text('重新读取设备列表'));
    await tester.pumpAndSettle();
    expect(client.forces, [false, true]);
    expect(find.text('设备列表尚未确认'), findsNothing);
    expect(find.text('暂无可管理的设备'), findsOneWidget);
  });

  testWidgets('部分清单保留已读到的设备，不把它当成完整清单', (tester) async {
    await _open(tester, _ReadOnly([
      _body(devices: [_confirmedRow], partial: true, pending: 1),
    ]));
    expect(find.text('设备列表尚未确认'), findsOneWidget);
    expect(find.text('还有 1 台设备待确认。'), findsOneWidget);
    expect(find.text('已读到的设备'), findsOneWidget);
    expect(find.text('暂无可管理的设备'), findsNothing);
  });

  testWidgets('清单完整性字段都未返回，不能显示确认过的空清单', (tester) async {
    await _open(tester, _ReadOnly([{'devices': []}]));
    expect(find.text('尚未确认清单是否完整。'), findsOneWidget);
    expect(find.text('暂无可管理的设备'), findsNothing);
  });
}
