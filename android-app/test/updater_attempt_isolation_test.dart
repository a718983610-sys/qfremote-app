import 'dart:async';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/constants.dart';
import 'package:qfremote/core/manifest.dart';
import 'package:qfremote/services/apk_verify.dart';
import 'package:qfremote/services/updater.dart';

// 只替换平台验签。完整 .part 的大小/SHA、互斥与发布均走实际更新服务。
class _PausedInspection implements ApkIdentityVerifier {
  final entered = Completer<File>();
  final finish = Completer<void>();

  @override
  Future<ApkIdentity> inspect(File apk) async {
    if (!entered.isCompleted) entered.complete(apk);
    await finish.future;
    return const ApkIdentity(
      packageName: kExpectedApkPackageName,
      signerCertSha256s: [kExpectedApkCertSha256],
    );
  }
}

void main() {
  test('超时后的同目录重试不碰首份临时文件，解锁后同名发布隔离', () async {
    final dir = await Directory.systemTemp.createTemp('qf-update-attempt-');
    addTearDown(() => dir.delete(recursive: true));
    final verifier = _PausedInspection();
    const origin = 'https://example.invalid';
    UpdateService service() =>
        UpdateService(trustedOrigin: origin, apkIdentityVerifier: verifier);

    const bytes = [5, 2, 9, 3];
    final entry = ReleaseEntry(
      version: '3.0.1',
      notes: '',
      url: '$origin/update.apk',
      size: bytes.length,
      sha256: sha256.convert(bytes).toString(),
    );
    final part = File('${dir.path}/${UpdateService.partFileName(entry)}');
    await part.writeAsBytes(bytes);
    Future<File> download() => service().downloadApk(
      entry,
      Directory(dir.path),
      (_, _, _) => fail('本地已收满，不应发起第二次网络下载'),
    );
    final first = download();
    try {
      expect((await verifier.entered.future).path, part.path);
      await expectLater(
        download(),
        throwsA(
          isA<FormatException>().having((e) => e.message, '原因', '已有更新下载正在进行。'),
        ),
      );
      expect(await part.readAsBytes(), bytes);
      expect(await dir.list().map((f) => f.path).toList(), [part.path]);
    } finally {
      verifier.finish.complete();
    }
    final a = await first;
    await part.writeAsBytes(bytes);
    final b = await download();
    expect(a.parent.path, isNot(b.parent.path));
    expect(await a.readAsBytes(), bytes);
    expect(await b.readAsBytes(), bytes);
    expect(await part.exists(), isFalse);
  });
}
