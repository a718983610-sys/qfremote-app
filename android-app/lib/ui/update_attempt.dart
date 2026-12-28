import 'dart:io';

import '../core/manifest.dart';

/// 一次下载对应一个对象。页面只接收当前对象、尚未结束的回调；
/// 版本号相同仍可能换包，保留已核对文件时必须核对完整的产物标识。
class UpdateAttempt {
  UpdateAttempt(this.entry);

  final ReleaseEntry entry;
  File? verified;
  String? error;
  bool opening = false;
  String? openError;
  int _received = 0;
  bool _sizeKnown = false;

  bool get pending => verified == null && error == null;

  bool matches(ReleaseEntry? other) =>
      other != null &&
      entry.version == other.version &&
      entry.sha256 == other.sha256 &&
      entry.url == other.url &&
      entry.size == other.size;

  /// 只把实收字节前进记为进展。长度有冲突时不沿用旧百分比，
  /// 更不能仅凭 HTTP 的 100% 宣称落盘和完整性核对成功。
  bool progress(int received, int? total) {
    if (!pending || received < _received) return false;
    final advanced = received > _received;
    _received = received;
    _sizeKnown =
        entry.size > 0 && total == entry.size && received <= entry.size;
    return advanced;
  }

  bool get awaitingCheck => pending && _sizeKnown && _received == entry.size;

  int? get percent {
    if (verified != null) return 100;
    if (!_sizeKnown || awaitingCheck) return null;
    return _received * 100 ~/ entry.size;
  }

  String get status {
    if (verified != null) return '下载完成，完整性核对通过';
    if (awaitingCheck) return '已接收全部字节，等待完整性核对结果…';
    if (percent != null) return '正在下载… $percent%';
    return '正在下载… ${(_received / 1048576).toStringAsFixed(1)} MB';
  }

  // 更新服务已将校验、续传、存储空间等错误转为面向用户的中文消息。
  // 绝不展示 FileSystemException 路径、异常栈、FormatException 源文。
  static String failure(Object e) {
    if (e is FormatException && e.source == null && e.message.isNotEmpty) {
      return e.message;
    }
    if (e is HttpException &&
        RegExp(r'^下载失败：HTTP [0-9]{3}$').hasMatch(e.message)) {
      return e.message;
    }
    if (e is FileSystemException) return '保存失败，请检查存储空间或权限后重试。';
    return '下载失败，请稍后重试。';
  }

  /// 仅用户点击后唤起系统安装器。唤起失败不是下载失败，不能放行强更。
  Future<void> open(
    Future<void> Function(File) openInstaller,
    void Function() refresh,
  ) async {
    final file = verified;
    if (file == null || opening) return;
    opening = true;
    openError = null;
    refresh();
    try {
      await openInstaller(file);
    } catch (_) {
      openError = '未能打开安装包，请稍后重试。';
    } finally {
      opening = false;
      refresh();
    }
  }
}
