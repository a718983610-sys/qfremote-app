import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/main.dart'
    show
        commitPageDownloadPart,
        discardPageDownloadPart,
        pageDownloadCandidateName,
        pageDownloadPartFile;

/// F-10 重名下载回归：先写临时 .part，成功原子改名自动避重名；
/// 失败／取消只删临时文件，同名旧文件不丢、不被截断。
void main() {
  late Directory dir;

  setUp(() async {
    dir = await Directory.systemTemp.createTemp('qf-page-download-');
  });

  tearDown(() async {
    if (await dir.exists()) await dir.delete(recursive: true);
  });

  test('候选名：第 0 个原名，之后 名 (n).ext／无扩展名 名 (n)', () {
    expect(pageDownloadCandidateName('report.pdf', 0), 'report.pdf');
    expect(pageDownloadCandidateName('report.pdf', 1), 'report (1).pdf');
    expect(pageDownloadCandidateName('report.pdf', 2), 'report (2).pdf');
    expect(pageDownloadCandidateName('README', 1), 'README (1)');
    expect(pageDownloadCandidateName('.hidden', 1), '.hidden (1)');
  });

  test('临时文件是同目录唯一 .part，不碰同名旧文件', () async {
    final old = File('${dir.path}/report.pdf');
    await old.writeAsString('old-content');
    final a = pageDownloadPartFile(dir, 'report.pdf');
    final b = pageDownloadPartFile(dir, 'report.pdf');
    expect(a.path, isNot(b.path));
    expect(a.path.endsWith('.part'), isTrue);
    expect(a.parent.path, dir.path);
    await a.writeAsString('new-content');
    expect(await old.readAsString(), 'old-content');
  });

  test('成功落盘避重名：旧文件原样，新文件改成 名 (1).ext', () async {
    final old = File('${dir.path}/report.pdf');
    await old.writeAsString('old-content');
    final also = File('${dir.path}/report (1).pdf');
    await also.writeAsString('older-copy');

    final part = pageDownloadPartFile(dir, 'report.pdf');
    await part.writeAsString('new-content');
    final saved = await commitPageDownloadPart(part, dir, 'report.pdf');

    expect(saved.path, '${dir.path}/report (2).pdf');
    expect(await saved.readAsString(), 'new-content');
    expect(await old.readAsString(), 'old-content');
    expect(await also.readAsString(), 'older-copy');
    expect(await part.exists(), isFalse);
  });

  test('无重名时按原名落盘', () async {
    final part = pageDownloadPartFile(dir, 'fresh.txt');
    await part.writeAsString('hello');
    final saved = await commitPageDownloadPart(part, dir, 'fresh.txt');
    expect(saved.path, '${dir.path}/fresh.txt');
    expect(await saved.readAsString(), 'hello');
    expect(await part.exists(), isFalse);
  });

  test('失败／取消只删 .part，同名旧文件不丢', () async {
    final old = File('${dir.path}/report.pdf');
    await old.writeAsString('old-content');
    final part = pageDownloadPartFile(dir, 'report.pdf');
    await part.writeAsString('partial-');

    await discardPageDownloadPart(part);

    expect(await part.exists(), isFalse);
    expect(await old.readAsString(), 'old-content');
    // 重复清理／空清理不抛。
    await discardPageDownloadPart(part);
    await discardPageDownloadPart(null);
    expect(await old.readAsString(), 'old-content');
  });

  test('并发同名落盘各得其名，不互相覆盖', () async {
    final old = File('${dir.path}/a.bin');
    await old.writeAsString('old');
    final parts = <File>[];
    for (var i = 0; i < 3; i++) {
      final part = pageDownloadPartFile(dir, 'a.bin');
      await part.writeAsString('new-$i');
      parts.add(part);
    }
    final saved = await Future.wait(
      parts.map((p) => commitPageDownloadPart(p, dir, 'a.bin')),
    );
    expect(saved.map((f) => f.path).toSet(), hasLength(3));
    expect(await old.readAsString(), 'old');
    final contents = <String>{};
    for (final f in saved) {
      contents.add(await f.readAsString());
    }
    expect(contents, {'new-0', 'new-1', 'new-2'});
  });
}
