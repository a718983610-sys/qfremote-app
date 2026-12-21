import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/app/session/qf_native_android_bootstrap.dart';

void main() {
  test('without provisioned defines the native composition stays closed', () {
    // CI runs this suite without QFR_NATIVE_* defines: the ordinary entry
    // must remain unavailable rather than inventing a binding.
    expect(QfrNativeComposition.provisioned, isFalse);
    expect(QfrNativeComposition.fromEnvironment(), isNull);
  });
}
