import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('Flutter test asset manifest and bundle select exact Standard A', () async {
    const path = 'assets/icon.png';
    final manifest = await AssetManifest.loadFromAssetBundle(rootBundle);
    final variants = manifest.getAssetVariants(path);
    expect(variants, isNotNull);
    expect(variants!.map((v) => v.key).toList(), <String>[path]);
    final ByteData bytes = await rootBundle.load(path);
    final asset = bytes.buffer.asUint8List(bytes.offsetInBytes, bytes.lengthInBytes);
    expect(asset.length, 969971);
    expect(sha256.convert(asset).toString(),
      '6ce743f4a9042b114eea67c38592d124ebc27c93b39db0855feefea1c6dbe3c0');
  });
}
