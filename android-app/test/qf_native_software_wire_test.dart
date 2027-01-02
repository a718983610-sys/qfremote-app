import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_software_wire.dart';

void main() {
  test('logout body is the exact canonical action-only request', () {
    expect(utf8.decode(QfrNativeWire.body('logout')), '{"action":"logout"}');
    expect(
      utf8.decode(QfrNativeWire.body('identify')),
      '{"action":"identify"}',
    );
  });

  test('logout body rejects extra fields like identify', () {
    expect(
      () => QfrNativeWire.body('logout', after: 'x'),
      throwsFormatException,
    );
    expect(
      () => QfrNativeWire.body('logout', deviceId: 'x'),
      throwsFormatException,
    );
  });
}
