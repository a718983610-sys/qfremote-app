import 'dart:async';
import 'dart:io';
import 'dart:math' as math;

import 'main_qfcore.dart' as product;

void main() => product.main();

/// 页面下载失败的用户面文案映射（H-5）：异常原文不上屏（VM-03 口径），
/// 按异常类型归一到正式中文。自抛的中文 FormatException 原样透传。
String pageDownloadFailureText(Object e) {
  if (e is FormatException) {
    return e.message.isNotEmpty ? e.message : '下载失败，请稍后重试。';
  }
  if (e is TimeoutException) {
    return '下载中断，网络不稳定，请重新下载。';
  }
  if (e is SocketException ||
      e is HttpException ||
      e is HandshakeException ||
      e is TlsException) {
    return '下载失败：无法连接服务器，请检查网络后重试。';
  }
  if (e is FileSystemException) {
    return '保存失败，请检查存储空间或权限后重试。';
  }
  return '下载失败，请稍后重试。';
}

/// F-10 重名下载：页面下载一律先写同目录下的唯一临时 `.part` 文件，
/// 成功后才原子改名落盘；同名旧文件全程不被截断／覆盖，失败或取消
/// 只删本次临时文件，旧文件原样保留。临时名带时间戳＋随机数，
/// 并发下载同名文件也各写各的 `.part`，互不踩踏。
File pageDownloadPartFile(Directory dir, String name) {
  final stamp = DateTime.now().microsecondsSinceEpoch;
  final rand = math.Random.secure().nextInt(1 << 32).toRadixString(16);
  return File('${dir.path}/.$name.$stamp-$rand.part');
}

/// 落盘候选名：第 0 个是原名，之后依次 `名 (1).ext`、`名 (2).ext`…
/// 自动避重名，绝不覆盖已有文件。
String pageDownloadCandidateName(String name, int index) {
  if (index <= 0) return name;
  final dot = name.lastIndexOf('.');
  final suffix = ' ($index)';
  if (dot > 0) {
    var base = name.substring(0, dot);
    final ext = name.substring(dot);
    if (base.length > 90) base = base.substring(0, 90);
    return '$base$suffix$ext';
  }
  final base = name.length > 90 ? name.substring(0, 90) : name;
  return '$base$suffix';
}

/// F-10：把下完的 `.part` 原子改名到最终名（同目录 rename）。
/// 先以 exclusive 方式占住候选名再 rename 覆盖自己占的空位：
/// 已有同名文件（含并发下载刚落盘的）占位必失败，自动换下一个
/// 候选名，不存在「查到不存在→改名覆盖别人」的竞态窗口。
/// 改名失败时清掉自己占的空位并抛错，`.part` 留给调用方删除。
Future<File> commitPageDownloadPart(
  File part,
  Directory dir,
  String name,
) async {
  for (var i = 0; ; i++) {
    final dest = File('${dir.path}/${pageDownloadCandidateName(name, i)}');
    try {
      await dest.create(exclusive: true);
    } on FileSystemException {
      if (await dest.exists()) continue;
      rethrow;
    }
    try {
      return await part.rename(dest.path);
    } catch (_) {
      try {
        if (await dest.exists()) await dest.delete();
      } catch (_) {}
      rethrow;
    }
  }
}

/// F-10：失败／取消时只删本次 `.part` 临时文件，绝不碰同名旧文件。
Future<void> discardPageDownloadPart(File? part) async {
  if (part == null) return;
  try {
    if (await part.exists()) await part.delete();
  } catch (_) {}
}

/// 截图空白判定（B20 返修，纯逻辑可单测）：采样 3×3 九宫格 9 个像素，
/// 全部同色**且为纯黑或纯白**才判空白。
/// 旧口径（5 像素全同色即判空白）会把合法均匀画面（纯色壁纸等）误判为
/// 空白；新口径下均匀彩色画面不再误判。
/// 注意：纯黑画面（远程黑屏、锁屏黑画面）与纯白画面仍会被判空白——
/// 采样仍不可靠的边界，须真机 3 次截图人工比对验证，见回报 B20。
bool isBlankSample(List<int> pixels) {
  if (pixels.isEmpty) return false;
  final first = pixels.first;
  if (pixels.any((p) => p != first)) return false;
  // RGBA 32 位像素：纯黑 (0,0,0,255) 或纯白 (255,255,255,255)。
  // ByteData.getUint32 读出的是大端拼接值：黑 0x000000FF，白 0xFFFFFFFF。
  return first == 0x000000FF || first == 0xFFFFFFFF;
}
