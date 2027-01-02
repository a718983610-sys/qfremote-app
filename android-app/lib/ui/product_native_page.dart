import 'dart:async';
import 'dart:collection';
import 'dart:io' show HttpException, SocketException;
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;
import 'package:flutter/services.dart';

import '../app/session/qf_native_product_contract.dart';
import '../app/session/qf_native_touch5.dart';
import '../app/session/qfr_session_admission.dart';
import 'product_session_unavailable.dart';
import 'theme.dart';

/// Actual native Android product page. It loads no HTML, iframe or WebView.
final class QfrNativeProductPage extends StatelessWidget {
  const QfrNativeProductPage({super.key, required this.binding});

  final QfrNativeProductBinding binding;

  @override
  Widget build(BuildContext context) {
    if (!binding.configured) {
      return const ProductSessionUnavailable(product: true);
    }
    return MaterialApp(
      title: 'QFRemote',
      theme: QfTheme.light(),
      darkTheme: QfTheme.dark(),
      debugShowCheckedModeBanner: false,
      // No route/deep-link table, Navigator, platform WebView or JS handlers.
      // EditableText requires an Overlay for the IME and selection UI.
      // Preserve the fixed product root: this does not add navigation routes.
      builder: (context, _) =>
          _ProductOverlay(key: ObjectKey(binding), binding: binding),
    );
  }
}

final class _ProductOverlay extends StatefulWidget {
  const _ProductOverlay({super.key, required this.binding});

  final QfrNativeProductBinding binding;

  @override
  State<_ProductOverlay> createState() => _ProductOverlayState();
}

final class _ProductOverlayState extends State<_ProductOverlay> {
  late final _entry = OverlayEntry(
    builder: (context) => _ProductSurface(binding: widget.binding),
  );

  @override
  Widget build(BuildContext context) => Overlay(initialEntries: [_entry]);

  @override
  void dispose() {
    _entry.remove();
    _entry.dispose();
    super.dispose();
  }
}

final class _ProductSurface extends StatefulWidget {
  const _ProductSurface({required this.binding});
  final QfrNativeProductBinding binding;

  @override
  State<_ProductSurface> createState() => _ProductSurfaceState();
}

final class _ProductSurfaceState extends State<_ProductSurface>
    with WidgetsBindingObserver {
  final _clock = Stopwatch()..start();
  final _directoryScroll = ScrollController();
  final _spentProofs = HashSet<Object>.identity();
  final _retiredAccounts = Expando<bool>();
  bool _front = false;
  bool _checking = false;
  bool _paired = false;
  static const _probeUnavailable = '连接服务暂时无法核对。未建立连接，请稍后再试。';
  String _probeMessage = _probeUnavailable;
  bool _auth = false;
  bool _firstDirectoryUnconfirmed = false;
  bool _disposed = false;
  int _probeEpoch = 0;
  int _authEpoch = 0;
  int _pageEpoch = 0;
  String? _status;
  ({QfrNativeDevice device, String hint})? _rowOutcome;
  QfrNativeLogin? _login;
  QfrNativeLogin? _pendingLogin;
  List<QfrNativeDevice> _devices = const [];
  String? _nextAfter;
  bool _loadingPage = false;
  bool _checkingEmptyDirectory = false;
  static const _firstDeviceGuideAddress = 'https://qfremote.top/help/#qfcore-guide';
  static const _firstFrameWaitNote = '画面尚未显示，可随时取消。';
  static const _directoryRetryLabel = '重试加载更多设备';
  static const _unconfirmedDirectoryNote =
      '登录核对通过前，此页不会显示设备目录；这不代表设备已被删除或解绑。';
  static const _directoryTimeoutNotice =
      '加载更多设备超时。已保留当前列表，可点“$_directoryRetryLabel”。';
  static const _directoryCancelledNotice =
      '已停止等待下一页。保留当前已核对的设备；可点“$_directoryRetryLabel”。';
  static const _directoryInterruptedNotice =
      '加载更多设备已中断。已保留当前列表，可点“$_directoryRetryLabel”。';
  String? _directoryNotice;
  Timer? _authExpiry;

  QfrNativeOpen? _view;
  QfrNativeLease? _lease;
  StreamSubscription<ui.Image?>? _frames;
  Timer? _watchdog;
  ui.Image? _image;
  Duration? _firstAt;
  QfrTouchGate? _touch;
  void Function()? _stopTouchWatch;
  ({QfrNativeOpen open, Object? proof})? _park;
  Timer? _resumeTimer;
  int _resumeStep = 0;
  static const _retryMs = [350, 750, 1500, 3000, 6000, 10000];
  // This page still shows one picture. The cap is the local view, not a
  // claim that several phones are already controlled.
  static const int _localViewCap = 1;
  List<QfrLiveSession> _admitted = const [];

  QfrNativeProductBinding get _binding => widget.binding;
  QfrNativeProductPort get _port => _binding.port;
  bool get _live => mounted && !_disposed;

  @override
  void initState() {
    super.initState();
    final binding = WidgetsBinding.instance;
    _front = binding.lifecycleState == AppLifecycleState.resumed;
    binding.addObserver(this);
    unawaited(_probe());
  }

  void _refresh() {
    if (_live) setState(() {});
  }

  void _retireGatewayProbe(String notice) {
    if (!_checking) return;
    _probeEpoch++;
    _checking = false;
    _probeMessage = notice;
  }

  void _stopWaitingForGateway() {
    if (!_front) return;
    _retireGatewayProbe('已停止等待网关核对，没有登录或连接设备。可手动重新核对。');
    _refresh();
  }

  Future<void> _probe() async {
    if (!_live || _checking || _paired) return;
    final epoch = ++_probeEpoch;
    _checking = true;
    bool currentProbe() => _live && _checking && _probeEpoch == epoch;
    _refresh();
    try {
      final challenge = _binding.challenge();
      final marker = await _port
          .probe(challenge)
          .timeout(const Duration(seconds: 8));
      if (!currentProbe()) return;
      _paired = _binding.acceptsMarker(challenge, marker);
      if (!_paired) {
        _probeMessage = '未能验证连接服务的来源。请确认使用官方版本，再重新核对。';
      }
    } catch (error) {
      if (!currentProbe()) return;
      _paired = false;
      _probeMessage = switch (error) {
        TimeoutException() => '核对连接服务超时。请检查网络后重试。',
        SocketException() => '暂时连不上连接服务。请检查网络后重试。',
        _ => _probeUnavailable,
      };
    } finally {
      if (currentProbe()) {
        _checking = false;
        _refresh();
      }
    }
  }

  bool _currentAuth(int epoch) =>
      _live && _front && _paired && _auth && _authEpoch == epoch;

  void _retire(QfrNativeLogin login) {
    if (_retiredAccounts[login] == true) return;
    _retiredAccounts[login] = true;
    try {
      _port.logout(login);
    } catch (_) {
      // Local authority remains gone. Native port owns server invalidation.
    }
  }

  void _stopWaitingForSignIn() {
    if (!_live || !_front || !_auth || _login != null) return;
    // Retire the page-local attempt and any already received login. A late
    // native response may still arrive; _currentAuth excludes that attempt.
    final checkingDirectory = _pendingLogin != null;
    _logout(
      notice: checkingDirectory
          ? '已停止等待首次设备核对。$_unconfirmedDirectoryNote 需要时请手动重新登录。'
          : '已停止等待登录核对。未打开设备列表；需要时请手动重新登录。',
      firstDirectoryUnconfirmed: checkingDirectory,
    );
  }

  Future<void> _signIn() async {
    if (!_front || !_paired || _auth || _login != null) return;
    final epoch = ++_authEpoch;
    _auth = true;
    _firstDirectoryUnconfirmed = false;
    _status = null;
    _refresh();
    QfrNativeLogin? receipt;
    var checkingFirstDirectory = false;
    try {
      final challenge = _binding.challenge();
      receipt = await _port
          .freshLogin(challenge)
          .then((login) {
            // Even a non-cooperative late TLS/native response is retired locally.
            if (!_currentAuth(epoch)) _retire(login);
            return login;
          })
          .timeout(const Duration(seconds: 30));
      if (!_currentAuth(epoch)) return;
      _pendingLogin = receipt;
      if (receipt.nonce != challenge.nonce ||
          !_binding.sameLiveLogin(receipt)) {
        throw const FormatException('Unconfirmed fresh login');
      }
      _refresh();

      checkingFirstDirectory = true;
      final query = _binding.challenge();
      final directory = await _port
          .directory(query, receipt)
          .timeout(const Duration(seconds: 8));
      if (!_currentAuth(epoch)) return;
      _checkPage(directory, query, receipt);
      _pendingLogin = null;
      _login = receipt;
      _devices = List.unmodifiable(directory.devices);
      _nextAfter = directory.nextAfter;
      _authExpiry = Timer(
        receipt.expiresAt.difference(DateTime.now()),
        () {
          if (identical(_login, receipt)) _expireDirectoryLogin();
        },
      );
    } catch (error) {
      if (receipt != null) _retire(receipt);
      if (_currentAuth(epoch)) {
        _pendingLogin = null;
        _firstDirectoryUnconfirmed = checkingFirstDirectory;
        final failure = switch (error) {
          TimeoutException() when checkingFirstDirectory =>
            '首次设备核对超时，未显示设备。请检查网络，再点“重新登录以查看设备”。',
          SocketException() when checkingFirstDirectory =>
            '首次设备核对未能连接网络，未显示设备。请检查网络，再点“重新登录以查看设备”。',
          _ when checkingFirstDirectory =>
            '首次设备列表未能确认。未显示设备，请点“重新登录以查看设备”重试。',
          _ => '登录未完成。请点“重新登录以查看设备”重试。',
        };
        _status = checkingFirstDirectory ? '$failure $_unconfirmedDirectoryNote' : failure;
      }
    } finally {
      if (_currentAuth(epoch)) {
        _auth = false;
        _refresh();
      }
    }
  }

  void _checkPage(
    QfrNativeDirectory page,
    QfrNativeChallenge request,
    QfrNativeLogin login, {
    String? after,
  }) {
    if (!identical(page.login, login) ||
        page.nonce != request.nonce ||
        !_binding.sameLiveLogin(login) ||
        page.devices.length > 32) {
      throw const FormatException('Directory scope mismatch');
    }
    String? cursor = after;
    for (final device in page.devices) {
      if (!device.valid ||
          (cursor != null && device.id.compareTo(cursor) <= 0)) {
        throw const FormatException('Directory cursor mismatch');
      }
      cursor = device.id;
    }
    if (page.nextAfter != null &&
        (page.devices.isEmpty || page.nextAfter != cursor)) {
      throw const FormatException('Unsafe next directory cursor');
    }
  }

  void _stopWaitingForNextPage() {
    if (!_loadingPage || !_front) return;
    // Ignore any result from the retired request, even if it still completes.
    _pageEpoch++;
    _loadingPage = false;
    _directoryNotice = _directoryCancelledNotice;
    _refresh();
  }

  Future<void> _nextPage() async {
    final after = _nextAfter;
    final login = _login;
    if (after == null ||
        login == null ||
        _loadingPage ||
        !_front ||
        _view != null || _park != null) {
      return;
    }
    if (!_binding.sameLiveLogin(login)) {
      _expireDirectoryLogin();
      return;
    }
    final pageEpoch = ++_pageEpoch;
    _loadingPage = true;
    _directoryNotice = null;
    _status = null; // The explicit directory request supersedes the prior view result.
    _rowOutcome = null;
    _refresh();
    bool currentPage() =>
        _live && _front && _pageEpoch == pageEpoch && identical(_login, login);
    try {
      final challenge = _binding.challenge();
      final next = await _port
          .directory(challenge, login, after: after)
          .timeout(const Duration(seconds: 8));
      if (!currentPage() || _nextAfter != after) return;
      _checkPage(next, challenge, login, after: after);
      _devices = List.unmodifiable([..._devices, ...next.devices]);
      _nextAfter = next.nextAfter;
      final count = next.devices.length;
      final end = _nextAfter == null ? '已到列表末尾。' : '';
      _directoryNotice = count == 0 ? '没有更多设备。' : '本页新增 $count 台设备。$end';
    } on TimeoutException {
      if (currentPage()) {
        if (_binding.sameLiveLogin(login)) {
          _directoryNotice = _directoryTimeoutNotice;
        } else {
          _returnToSignInAfterDirectoryFailure('未能继续核对设备。请点“重新登录以查看设备”。');
        }
      }
    } catch (error) {
      if (currentPage()) {
        _returnToSignInAfterDirectoryFailure(
          error is SocketException
              ? '加载更多设备时网络中断。请检查网络，再点“重新登录以查看设备”。'
              : '未能继续核对设备。请点“重新登录以查看设备”。',
        );
      }
    } finally {
      if (currentPage()) {
        _loadingPage = false;
        _refresh();
      }
    }
  }

  void _stopWaitingForEmptyRecheck() {
    if (!_front || !_checkingEmptyDirectory) return;
    // Only stop waiting in this UI; the bridge may still finish the request.
    _pageEpoch++;
    _checkingEmptyDirectory = false;
    _directoryNotice =
        '已停止等待设备重查，未取得新列表。可手动再试，不会自动连接。';
    _refresh();
  }

  Future<void> _recheckEmptyDirectory() async {
    final login = _login;
    if (!_live || !_front || login == null || _devices.isNotEmpty ||
        _loadingPage || _checkingEmptyDirectory || _view != null || _park != null) {
      return;
    }
    if (!_binding.sameLiveLogin(login)) {
      _expireDirectoryLogin();
      return;
    }
    final pageEpoch = ++_pageEpoch;
    _checkingEmptyDirectory = true;
    _status = null;
    _directoryNotice = '正在重新核对设备…';
    _refresh();
    bool current() =>
        _live && _front && _pageEpoch == pageEpoch && identical(_login, login);
    try {
      final challenge = _binding.challenge();
      final directory = await _port.directory(challenge, login)
          .timeout(const Duration(seconds: 8));
      if (!current()) return;
      _checkPage(directory, challenge, login);
      _devices = List.unmodifiable(directory.devices);
      _nextAfter = directory.nextAfter;
      _directoryNotice = _devices.isEmpty ? '本次核对后仍没有可查看设备。' : '已重新核对设备。';
    } on TimeoutException {
      if (current()) {
        if (_binding.sameLiveLogin(login)) {
          _directoryNotice = '重新核对设备超时，未取得新列表。可手动再试。';
        } else {
          _expireDirectoryLogin();
        }
      }
    } catch (_) {
      if (current()) {
        _returnToSignInAfterDirectoryFailure(
          '未能重新核对设备。请点“重新登录以查看设备”重试。',
        );
      }
    } finally {
      if (current()) {
        _checkingEmptyDirectory = false;
        _refresh();
      }
    }
  }

  bool _mayView(QfrNativeOpen attempt) =>
      _live &&
      _front &&
      identical(_view, attempt) &&
      identical(_login, attempt.login) &&
      _binding.sameLiveLogin(attempt.login);

  Future<ui.Image> _decode(QfrNativeFrame frame) {
    final decoded = Completer<ui.Image>();
    ui.decodeImageFromPixels(
      frame.pixels,
      frame.width,
      frame.height,
      ui.PixelFormat.rgba8888,
      decoded.complete,
    );
    return decoded.future;
  }

  Future<void> _begin(QfrNativeDevice chosen, {Object? proof}) async {
    final login = _login;
    if (!_live ||
        !_front ||
        login == null ||
        _view != null ||
        _loadingPage ||
        !_devices.any(chosen.sameScope)) {
      return;
    }
    if (!_binding.sameLiveLogin(login)) {
      _expireDirectoryLogin();
      return;
    }
    _noteAdmitted(chosen.id);
    _rowOutcome = null;
    final attempt = QfrNativeOpen(
      challenge: _binding.challenge(),
      login: login,
      device: chosen,
      continuity: proof,
    );
    _view = attempt;
    _status = '正在核对授权并等待新的首帧';
    _watchdog = Timer(
      const Duration(seconds: 22),
      () {
        if (_firstAt == null || !_reconnect(attempt)) {
          _end(attempt, watchdogExpired: true);
        }
      },
    );
    _refresh();

    try {
      final lease = await _port.open(attempt);
      if (!_mayView(attempt)) {
        _stopTransport(attempt, preserve: false);
        return;
      }
      if (!identical(lease.login, login) ||
          lease.nonce != attempt.challenge.nonce ||
          lease.origin != _binding.origin ||
          lease.mime != qfrNativeFrameMime ||
          !lease.device.sameScope(chosen)) {
        throw const FormatException('View lease scope mismatch');
      }
      _lease = lease;
      _frames = QfrNativeFrames.forDisplay(lease.bytes)
          .asyncMap((frame) async {
            if (!_mayView(attempt)) return null;
            final image = await _decode(frame);
            if (!_mayView(attempt)) {
              image.dispose();
              return null;
            }
            return image;
          })
          .listen(
            (image) {
              if (image == null) return;
              if (!_mayView(attempt)) {
                image.dispose();
                if (identical(_view, attempt)) _logout();
                return;
              }
              final oldImage = _image;
              _image = image;
              if (_firstAt == null) {
                _firstAt = _clock.elapsed;
                _resumeStep = 0;
                _touch = _composeTouch(attempt, lease);
                if (!_mayView(attempt)) return;
              }
              _status = _touch == null ? '正在查看实时画面（只读）' : '正在查看实时画面';
              oldImage?.dispose();
              _refresh();
            },
            onError: (Object error, StackTrace stack) {
              if ((error is SocketException || error is TimeoutException ||
                      error is HttpException) && _reconnect(attempt, network: true)) {
                return;
              }
              _end(attempt, failed: true);
            },
            onDone: () {
              if (!_reconnect(attempt)) _end(attempt);
            },
            cancelOnError: true,
          );
    } catch (error) {
      if (error is SocketException || error is TimeoutException || error is HttpException) {
        if (_reconnect(attempt, network: true)) return;
        _end(attempt, failed: true, openingNetworkError: true);
        return;
      }
      _end(attempt, failed: true);
    }
  }

  // A media segment can finish well before the signed login expires.
  // Never carry a frame, queued gesture or host control grant into the next lease.
  bool _reconnect(QfrNativeOpen attempt, {bool network = false}) {
    if (!_mayView(attempt) || !_devices.any(attempt.device.sameScope)) {
      return false;
    }
    final proof = _lease?.continuity;
    if (proof == null && !network) return false;
    if (proof != null && _spentProofs.contains(proof)) return false;
    _park = (open: attempt, proof: proof);
    _closeView(preserve: proof != null);
    if (_park == null) {
      _status = '连接已停止，可重新选择设备。';
      _refresh();
      return true;
    }
    final delay = _retryMs[math.min(_resumeStep++, _retryMs.length - 1)];
    _status = '正在自动接回原设备，可点“停止查看”断开。';
    _resumeTimer?.cancel();
    _resumeTimer = Timer(Duration(milliseconds: delay), _resumeOriginal);
    _refresh();
    return true;
  }

  void _resumeOriginal() {
    _resumeTimer?.cancel();
    _resumeTimer = null;
    if (!_live || !_front) return;
    final last = _park;
    if (last == null) return;
    _park = null;
    final proof = last.proof;
    if (identical(last.open.login, _login) &&
        _binding.sameLiveLogin(last.open.login) &&
        _devices.any(last.open.device.sameScope) &&
        (proof == null || _spentProofs.add(proof))) {
      unawaited(_begin(last.open.device, proof: proof));
    } else {
      _stopTransport(last.open, preserve: false);
      _status = '当前授权已变化，已停止接回原设备。';
      _refresh();
    }
  }

  void _noteAdmitted(String deviceId) {
    if (deviceId.isEmpty) return;
    final decision = admitSession(
      _admitted,
      QfrLiveSession(
        id: deviceId,
        startedAt: DateTime.now().millisecondsSinceEpoch,
      ),
      cap: _localViewCap,
    );
    _admitted = decision.kept;
    final evicted = decision.evicted;
    if (evicted != null &&
        evicted.id != deviceId &&
        _view != null &&
        _view!.device.id == evicted.id) {
      _closeView();
    }
  }

  QfrTouchGate? _composeTouch(QfrNativeOpen open, QfrNativeLease lease) {
    try {
      final trust = _binding.bindTouch?.call(open);
      if (trust == null) return null;
      final id = trust.scope;
      if (!identical(id.account, open.login.account) ||
          id.generation != open.login.generation ||
          id.device != open.device.id ||
          id.binding != open.device.binding ||
          id.access != open.device.access) {
        return null;
      }
      final gate = QfrTouchGate(
        id,
        trust.port,
        () =>
            _front &&
            identical(_view, open) &&
            identical(_lease, lease) &&
            _mayView(open),
      );
      final watch = watchQfrTouchRevocation(trust.port, id, () {
        if (identical(_view, open) && identical(_lease, lease)) {
          _end(open);
          _status = '宿主已撤回控制，画面已关闭';
          _refresh();
        }
      });
      if (!_mayView(open)) {
        watch?.call();
        return null;
      }
      if (watch == null) return null;
      _stopTouchWatch = watch;
      return [
            QfrTouchAction.tap,
            QfrTouchAction.copy,
            QfrTouchAction.paste,
          ].any(gate.available)
          ? gate
          : null;
    } catch (_) {
      return null;
    }
  }

  void _stopTransport(QfrNativeOpen active, {required bool preserve}) {
    try {
      _port.stop(active, preserveContinuity: preserve);
    } catch (_) {
      if (preserve) {
        _park = null;
        _stopTransport(active, preserve: false);
      }
    }
  }

  void _closeView({bool preserve = false}) {
    final active = _view;
    if (active != null) {
      _admitted = [
        for (final row in _admitted)
          if (row.id != active.device.id) row,
      ];
    }
    final frames = _frames;
    final image = _image;
    _touch = null;
    _view = null;
    _lease = null;
    _frames = null;
    _firstAt = null;
    _image = null; // lose display eligibility before the native port is called
    final cancelTouchWatch = _stopTouchWatch;
    _stopTouchWatch = null;
    cancelTouchWatch?.call();
    _watchdog?.cancel();
    _watchdog = null;
    image?.dispose();
    if (active != null) _stopTransport(active, preserve: preserve);
    if (frames != null) unawaited(frames.cancel().catchError((Object _) {}));
  }

  void _forgetView() {
    _resumeTimer?.cancel();
    _resumeTimer = null;
    _resumeStep = 0;
    final parked = _park;
    _park = null;
    _closeView();
    if (parked != null) _stopTransport(parked.open, preserve: false);
  }

  void _end(
    QfrNativeOpen attempt, {
    bool failed = false,
    bool openingNetworkError = false,
    bool watchdogExpired = false,
  }) {
    if (!identical(attempt, _view)) return;
    final noFrameWasShown = _firstAt == null;
    _forgetView();
    if (failed) {
      _logout();
      if (openingNetworkError) {
        _status = '未能连接查看服务。请检查网络，再重新登录核对设备。';
      } else if (noFrameWasShown) {
        _status = '未显示画面。请重新登录核对授权，再选择设备。';
      } else {
        _status = '画面已关闭，请重新登录核对授权';
      }
    } else {
      if (!noFrameWasShown) {
        _rowOutcome = (
          device: attempt.device,
          hint: '本次查看已结束，可手动选择此设备。不会自动重新连接。',
        );
        _status = '本次画面已关闭。需要继续时，请手动选择原设备。不会自动重新连接。';
      } else {
        _rowOutcome = (
          device: attempt.device,
          hint: '未显示画面。设备和网络正常后，可再次选择此设备。',
        );
        _status = watchdogExpired
            ? '等待首帧超时，未打开画面。请检查设备和网络，再手动重新选择设备。不会自动重新连接。'
            : '未收到首帧，未显示画面。请检查设备和网络，再手动重新选择设备。不会自动重新连接。';
      }
    }
    _refresh();
  }

  void _returnToSignInAfterDirectoryFailure(String message) {
    _logout(notice: '$message $_unconfirmedDirectoryNote');
  }

  void _expireDirectoryLogin() {
    _returnToSignInAfterDirectoryFailure(
      '登录状态已失效。请点“重新登录以查看设备”核对，不会自动连接。',
    );
  }

  void _logout({String? notice, bool firstDirectoryUnconfirmed = false}) {
    _authEpoch++;
    _pageEpoch++;
    _auth = false;
    final login = _login;
    final pending = _pendingLogin;
    _login = _pendingLogin = null;
    _devices = const [];
    _rowOutcome = null;
    _nextAfter = null;
    _loadingPage = false;
    _checkingEmptyDirectory = false;
    _directoryNotice = null;
    _authExpiry?.cancel();
    _authExpiry = null;
    _forgetView();
    _spentProofs.clear();
    _status = notice;
    _firstDirectoryUnconfirmed = firstDirectoryUnconfirmed;
    if (login != null) _retire(login);
    if (pending != null) _retire(pending);
    _refresh();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.detached) {
      _front = false;
      _retireGatewayProbe('网关核对已中断。请手动重新核对。');
      _logout();
      return;
    }
    final front = state == AppLifecycleState.resumed;
    if (front == _front) return;
    _front = front;
    if (!front) {
      _retireGatewayProbe('网关核对已中断。请手动重新核对。');
      _rowOutcome = null;
      _pageEpoch++;
      if (_loadingPage) _directoryNotice = _directoryInterruptedNotice;
      if (_checkingEmptyDirectory) {
        _directoryNotice = '重新核对设备已中断。返回后可手动再试，不会自动连接。';
      }
      _loadingPage = false;
      _checkingEmptyDirectory = false;
      if (_auth) {
        final checkingDirectory = _pendingLogin != null;
        _logout(
          notice: checkingDirectory
              ? '首次设备核对已中断。$_unconfirmedDirectoryNote 回到此页可手动重新登录。'
              : '登录核对已中断。未打开设备列表，回到此页可手动重新登录。',
          firstDirectoryUnconfirmed: checkingDirectory,
        );
        return;
      }
      final active = _view;
      final proof = _lease?.continuity;
      final firstAt = _firstAt;
      _resumeTimer?.cancel();
      _resumeTimer = null;
      if (active != null &&
          proof != null &&
          firstAt != null &&
          !_spentProofs.contains(proof) &&
          _binding.sameLiveLogin(active.login)) {
        _park = (open: active, proof: proof);
      }
      _closeView(preserve: _park != null);
      if (_park != null) {
        _status = '画面已暂停';
      } else if (!_firstDirectoryUnconfirmed) {
        // Keep the first-directory explanation until a new manual sign-in.
        // Repeated background switches must not erase it or reopen a request.
        _status = null;
      }
    } else {
      final login = _login;
      if (login != null && !_binding.sameLiveLogin(login)) {
        _expireDirectoryLogin();
        return;
      }
      _resumeOriginal();
    }
    _refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _disposed = true;
    _logout();
    _directoryScroll.dispose();
    super.dispose();
  }

  // Compare display names only. Never use this key for the viewed device.
  String _deviceNameKey(String label) => String.fromCharCodes(
    label.runes.map((code) {
      if (code == 0x3000) return 0x20;
      if (code >= 0xff01 && code <= 0xff5e) return code - 0xfee0;
      return code;
    }),
  ).trim().toLowerCase();

  Set<String> get _similarDeviceNames {
    final names = <String>{};
    final duplicates = <String>{};
    for (final device in _devices) {
      final key = _deviceNameKey(device.label);
      if (key.isNotEmpty && !names.add(key)) duplicates.add(key);
    }
    return duplicates;
  }

  Widget _directoryDeviceRow(QfrNativeDevice device, String closeViewLabel, bool similarName) {
    final enabled = _view == null && _park == null && !_loadingPage;
    final VoidCallback? open = enabled ? () => unawaited(_begin(device)) : null;
    final identifier = '设备编号：${device.id}';
    final blockedHint = _loadingPage
        ? '正在核对下一页，核对结束后可再选择设备。'
        : enabled ? null : '请先点“$closeViewLabel”，再选择设备。';
    final nameHint = similarName ? '名称相近，请核对设备编号。' : null;
    final previous = _rowOutcome;
    final returnHint = enabled && previous != null && previous.device.sameScope(device)
        ? previous.hint
        : null;
    final action = Semantics(
      key: ValueKey('qfr-native-device-${device.id}'),
      container: true,
      excludeSemantics: true,
      button: true,
      enabled: enabled,
      label: '只读查看，${device.label}，$identifier',
      hint: blockedHint ?? returnHint ?? nameHint,
      onTap: open,
      child: Card(
        margin: const EdgeInsets.only(bottom: 8),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(width: enabled ? 1 : 1, style: BorderStyle.solid),
        ),
        child: ListTile(
        leading: Text(enabled ? '○' : '⊘', semanticsLabel: enabled ? '未选' : '不可用'),
        trailing: Text(enabled ? '查看 ›' : '⊘ 不可用'),
        title: Text(device.label),
        subtitle: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(identifier),
            const Text('状态：列表未提供在线状态，点「查看 ›」后核对；未选为 ○，不可用为 ⊘。'),
            if (nameHint != null) Text(nameHint),
            if (blockedHint != null) Text(blockedHint),
            if (returnHint != null) Text(returnHint),
          ],
        ),
        enabled: enabled,
        onTap: open,
        ),
      ),
    );
    if (!similarName && returnHint == null) return action;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        action,
        ExpansionTile(
          key: ValueKey('qfr-native-id-disclosure-${device.id}'),
          title: Text(
            '核对或复制编号',
            semanticsLabel: '核对或复制编号：${device.label}，$identifier',
          ),
          expandedCrossAxisAlignment: CrossAxisAlignment.start,
          childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
          children: [
            const Text('长按编号可手动复制，不会连接设备。不要公开分享设备编号。'),
            SelectableText(device.id, textDirection: TextDirection.ltr),
          ],
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final login = _login;
    final image = _image;
    final waitingForFirstFrame = _view != null && _firstAt == null;
    final closeViewLabel = waitingForFirstFrame ? '取消查看' : '停止查看';
    final highContrast = MediaQuery.highContrastOf(context);
    final exitInk = Theme.of(context).colorScheme.onSurface;
    final currentTarget = (_view ?? _park?.open)?.device;
    final duplicateNames = _similarDeviceNames;
    final width = MediaQuery.sizeOf(context).width;
    final largeText = MediaQuery.textScalerOf(context).scale(20) >= 30;
    final compactToolbar = width < 360 || (width < 560 && largeText);
    return Scaffold(
      appBar: AppBar(
        title: Text(compactToolbar ? '只读查看' : 'QFRemote · 只读查看'),
        actions: [
          if (login != null)
            if (compactToolbar)
              IconButton(
                onPressed: _logout,
                tooltip: '⚠ 退出登录（将退出）',
                style: IconButton.styleFrom(
                  minimumSize: const Size.square(48),
                  visualDensity: VisualDensity.standard,
                ),
                icon: const Icon(Icons.logout),
              )
            else
              OutlinedButton(onPressed: _logout, child: const Text('⚠ 退出登录')),
        ],
      ),
      body: SafeArea(
        child: ListView(
          controller: _directoryScroll,
          // The directory page is bounded (one verified page of devices
          // plus status/help rows). Build it fully so large-text users and
          // screen readers can reach every row without lazy-build gaps
          // hiding off-screen devices, hints and recovery actions.
          scrollCacheExtent: const ScrollCacheExtent.pixels(20000),
          padding: const EdgeInsets.all(24),
          children: [
            if (_checking)
              Semantics(liveRegion: true, child: const Text('正在核对只读网关')),
            if (_checking && _front)
              OutlinedButton(
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(48, 48),
                  visualDensity: VisualDensity.standard,
                ),
                onPressed: _stopWaitingForGateway,
                child: const Text('停止等待网关核对'),
              ),
            if (!_checking && !_paired) ...[
              Semantics(
                liveRegion: true,
                child: Text(_probeMessage),
              ),
              OutlinedButton(
                onPressed: _front ? _probe : null,
                child: const Text('重新核对网关'),
              ),
            ],
            if (_paired && login == null)
              FilledButton(
                onPressed: _auth || !_front ? null : _signIn,
                child: const Text('重新登录以查看设备'),
              ),
            if (_auth)
              Semantics(
                liveRegion: true,
                child: Text(_pendingLogin == null ? '正在核对登录状态' : '正在核对可查看设备'),
              ),
            if (_auth && _front)
              SizedBox(
                width: double.infinity,
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(48, 48),
                    visualDensity: VisualDensity.standard,
                  ),
                  onPressed: _stopWaitingForSignIn,
                  child: Text(
                    _pendingLogin == null ? '停止等待登录核对' : '停止等待首次设备核对',
                    textAlign: TextAlign.center,
                  ),
                ),
              ),
            if (_status case final status?)
              Semantics(liveRegion: true, child: Text(status)),
            if (_front && !_auth && _firstDirectoryUnconfirmed)
              const ProductDirectoryHelp(),
            if (login != null && _front && _binding.sameLiveLogin(login)) ...[
              if (_view != null || _park != null)
                SizedBox(
                  width: double.infinity,
                  child: TextButton(
                    style: TextButton.styleFrom(
                      foregroundColor: exitInk,
                      minimumSize: const Size(48, 48),
                      visualDensity: VisualDensity.standard,
                    ).copyWith(
                      side: WidgetStateProperty.resolveWith<BorderSide>((states) =>
                        BorderSide(color: exitInk, width: states.contains(WidgetState.focused)
                            ? (highContrast ? 3 : 2)
                            : (highContrast ? 2 : 1))),
                    ),
                    onPressed: () {
                      final cancelled = _view;
                      _forgetView();
                      _rowOutcome = cancelled == null
                          ? null
                          : (
                              device: cancelled.device,
                              hint: waitingForFirstFrame
                                  ? '已取消查看，可手动选择此设备。不会撤销设备授权，也不会自动重新连接。'
                                  : '本机画面已关闭，可手动选择此设备。不会撤销设备授权，也不会自动重新连接。',
                            );
                      _status = waitingForFirstFrame
                          ? '已取消查看。此操作不会撤销设备授权，也不会自动重新连接。可手动选择设备。'
                          : '本机画面已关闭。此操作不会撤销设备授权，也不会自动重新连接。';
                      _refresh();
                    },
                    child: Semantics(
                      hint: waitingForFirstFrame ? _firstFrameWaitNote : null,
                      child: Text(closeViewLabel),
                    ),
                  ),
                ),
              if (waitingForFirstFrame)
                const ExcludeSemantics(child: Text(_firstFrameWaitNote)),
              if (currentTarget != null)
                Semantics(
                  key: const ValueKey('qfr-current-view-target'),
                  header: true,
                  container: true,
                  excludeSemantics: true,
                  label: '所选设备：${currentTarget.label}，设备编号：${currentTarget.id}',
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('所选设备', style: Theme.of(context).textTheme.labelLarge),
                        Text(
                          currentTarget.label,
                          softWrap: true,
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                        Text(
                          '设备编号：${currentTarget.id}',
                          softWrap: true,
                          style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                            fontFamily: 'monospace',
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              if (image != null)
                if (_touch case final touch?)
                  QfrNativeTouchSurface(
                    key: ObjectKey(touch),
                    image: image,
                    gate: touch,
                  )
                else
                  ExcludeSemantics(
                    child: RawImage(
                      key: const ValueKey('qfr-native-first-frame'),
                      image: image,
                      fit: BoxFit.contain,
                    ),
                  ),
              if (_devices.isEmpty)
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Semantics(
                          header: true,
                          liveRegion: true,
                          child: Text(
                            '暂无可查看设备',
                            style: Theme.of(context).textTheme.titleMedium,
                          ),
                        ),
                        const SizedBox(height: 8),
                        const Text(
                          '当前账号已完成本次设备核对，但没有可查看设备。若已在电脑端完成设备登记，先确认是同一账号。',
                        ),
                        const SizedBox(height: 16),
                        Semantics(
                          header: true,
                          child: Text(
                            '官方接入指南',
                            style: Theme.of(context).textTheme.titleSmall,
                          ),
                        ),
                        const SizedBox(height: 4),
                        const Text(
                          '3.0 自助登记暂未开放。开放后由设备拥有者自行选择权限，不需要站长审批。只看说明不必退出；可长按复制地址查看指南。',
                        ),
                        const SizedBox(height: 4),
                        const Text('官方接入指南地址（长按复制 ›）：'),
                        SelectableText(
                          _firstDeviceGuideAddress,
                          style: Theme.of(context).textTheme.bodyMedium,
                        ),
                        const SizedBox(height: 16),
                        const Text(
                          '若已在电脑端完成登记，可点“重新核对设备”，无需退出。若要换账号，可先退出，再点“重新登录以查看设备”。退出不会自动登录、绑定设备或开启远程连接。',
                        ),
                        const SizedBox(height: 8),
                        SizedBox(
                          width: double.infinity,
                          child: FilledButton(
                            style: FilledButton.styleFrom(
                              minimumSize: const Size(48, 48),
                              visualDensity: VisualDensity.standard,
                            ),
                            onPressed: _checkingEmptyDirectory ? null : _recheckEmptyDirectory,
                            child: const Text(
                              '重新核对设备',
                              textAlign: TextAlign.center,
                            ),
                          ),
                        ),
                        if (_checkingEmptyDirectory)
                          SizedBox(
                            width: double.infinity,
                            child: OutlinedButton(
                              style: OutlinedButton.styleFrom(
                                minimumSize: const Size(48, 48),
                                visualDensity: VisualDensity.standard,
                              ),
                              onPressed: _stopWaitingForEmptyRecheck,
                              child: const Text(
                                '停止等待设备重查',
                                textAlign: TextAlign.center,
                              ),
                            ),
                          ),
                        if (_directoryNotice case final notice?)
                          Semantics(liveRegion: true, child: Text(notice)),
                        const SizedBox(height: 8),
                        SizedBox(
                          width: double.infinity,
                          child: OutlinedButton(
                            style: OutlinedButton.styleFrom(
                              minimumSize: const Size(48, 48),
                              visualDensity: VisualDensity.standard,
                            ),
                            onPressed: _logout,
                            child: const Text(
                              '⚠ 退出并返回登录（将退出）',
                              textAlign: TextAlign.center,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              if (_devices.isNotEmpty && _view == null && _park == null)
                Semantics(
                  header: true,
                  child: Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Text(
                      '选择设备查看（只读）',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                ),
              if (_devices.isNotEmpty && _view == null && _park == null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Text('当前显示 ${_devices.length} 台，不是账号设备总数，也不代表套餐名额。会员等级以账号页「普通 / PRO」文字徽标为准，不靠颜色区分。'),
                ),
              if (_view == null && _park == null && duplicateNames.isNotEmpty)
                Semantics(
                  liveRegion: true,
                  child: const Padding(
                    padding: EdgeInsets.only(bottom: 8),
                    child: Text('有同名设备，请核对完整设备编号，不能只凭名称。'),
                  ),
                ),
              for (final device in _devices)
                _directoryDeviceRow(device, closeViewLabel, duplicateNames.contains(_deviceNameKey(device.label))),
              if (_view == null && _loadingPage)
                Semantics(
                  liveRegion: true,
                  child: const Text('正在加载更多设备。已保留当前列表，查看前仍需核对授权。'),
                )
              else if (_directoryNotice case final notice? when _view == null && _devices.isNotEmpty)
                Semantics(liveRegion: true, child: Text(notice)),
              if (_view == null && _loadingPage)
                TextButton(
                  style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                  onPressed: _stopWaitingForNextPage,
                  child: const Text('停止等待下一页'),
                ),
              if (_view == null && _park == null && !_loadingPage &&
                  (_directoryNotice == _directoryTimeoutNotice ||
                   _directoryNotice == _directoryInterruptedNotice))
                const ProductDirectoryHelp(),
              if (_view == null && _park == null && !_loadingPage &&
                  (_devices.length >= 8 ||
                   _directoryNotice == _directoryTimeoutNotice ||
                   _directoryNotice == _directoryInterruptedNotice))
                TextButton(
                  style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                  onPressed: () {
                    if (_directoryScroll.hasClients) {
                      _directoryScroll.jumpTo(_directoryScroll.position.minScrollExtent);
                    }
                  },
                  child: const Text('回到设备列表开头'),
                ),
              if (_nextAfter != null)
                SizedBox(
                  width: double.infinity,
                  child: TextButton(
                    style: TextButton.styleFrom(
                      minimumSize: const Size(48, 48),
                      visualDensity: VisualDensity.standard,
                    ),
                    onPressed: _loadingPage || _view != null || _park != null ? null : _nextPage,
                    child: Text(
                      _directoryNotice == _directoryTimeoutNotice ||
                              _directoryNotice == _directoryInterruptedNotice ||
                              _directoryNotice == _directoryCancelledNotice
                          ? _directoryRetryLabel
                          : '加载更多设备',
                      textAlign: TextAlign.center,
                    ),
                  ),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

final class QfrNativeTouchSurface extends StatefulWidget {
  const QfrNativeTouchSurface({
    super.key,
    required this.image,
    required this.gate,
    this.onTrace,
    this.onPadTrace,
  });
  final ui.Image image;
  final QfrTouchGate gate;
  final void Function(Map<String, Object?> trace)? onTrace;
  final void Function(Map<String, Object?> trace)? onPadTrace;

  @override
  State<QfrNativeTouchSurface> createState() => _TouchSurfaceState();
}

final class _TouchSample {
  const _TouchSample(this.position, this.at);
  final Offset position;
  final Duration at;
}

final class _TouchGesture {
  _TouchGesture({
    required this.id,
    required this.pointerId,
    required this.start,
  }) : last = start,
       clock = Stopwatch()..start(),
       samples = <_TouchSample>[_TouchSample(start, Duration.zero)] {
    trace = <String, Object?>{
      'id': id,
      'mode': 'pending',
      'axis': null,
      'events': <String, int>{
        'pointerdown': 1,
        'pointermove': 0,
        'pointerup': 0,
        'pointercancel': 0,
      },
      'scrollRequests': 0,
      'scrollAcks': 0,
      'scrollFails': 0,
      'coalescedMoves': 0,
      'sentUnits': 0,
      'ackedUnits': 0,
      'lostUnits': 0,
      'firstMoveEmitMs': null,
      'firstMoveReplyMs': null,
      'firstFrameAfterMoveMs': null,
      'firstMoveDelta': null,
      'stages': <String, double>{},
      'lastRoundTripMs': null,
    };
  }
  final int id;
  final int pointerId;
  final Offset start;
  final Stopwatch clock;
  final List<_TouchSample> samples;
  late final Map<String, Object?> trace;
  Offset last;
  String mode = 'pending';
  String? axis;
  double desired = 0;
  int emitted = 0;
  bool inflight = false;
  bool failed = false;
  bool cancelled = false;
  bool released = false;
  bool inertiaActive = false;
  Timer? inertiaTimer;
  bool waiting = false;
  Duration releaseAt = Duration.zero;
  Duration inertiaLast = Duration.zero;
  double inertiaVelocity = 0;
  double get nowMs => clock.elapsedMicroseconds / 1000.0;
}

final class _PadGesture {
  _PadGesture(this.start) {
    trace = <String, Object?>{
      'id': 0,
      'mode': 'pending',
      'axis': null,
      'events': <String, int>{
        'pointerdown': 1,
        'pointermove': 0,
        'pointerup': 0,
        'pointercancel': 0,
        'twoFingerDown': 0,
      },
      'moveRequests': 0,
      'moveAcks': 0,
      'moveFails': 0,
      'scrollRequests': 0,
      'scrollAcks': 0,
      'scrollFails': 0,
      'sentDx': 0,
      'sentDy': 0,
      'ackedDx': 0,
      'ackedDy': 0,
      'sentScroll': 0,
      'ackedScroll': 0,
      'lostDx': 0,
      'lostDy': 0,
      'firstMoveEmitMs': null,
      'firstMoveReplyMs': null,
      'firstFrameAfterMoveMs': null,
      'firstScrollEmitMs': null,
      'actions': <String>[],
      'stages': <String, double>{},
    };
  }
  final Offset start;
  Offset last = Offset.zero;
  final Stopwatch clock = Stopwatch()..start();
  late final Map<String, Object?> trace;
  String mode = 'pending';
  String? axis;
  bool released = false;
  bool cancelled = false;
  bool moved = false;
  bool long = false;
  bool dragGesture = false;
  bool waiting = false;
  bool twoMoved = false;
  double sens = 1;
  Offset? twoStartCenter;
  Offset? lastCenter;
  Timer? holdTimer;
  double get nowMs => clock.elapsedMicroseconds / 1000.0;
}

final class _TouchSurfaceState extends State<QfrNativeTouchSurface> {
  final _focus = FocusNode();
  final _text = TextEditingController();
  Offset? _tap2;
  _TouchGesture? _activeGesture;
  _TouchGesture? _scrollGesture;
  _TouchGesture? _sendingGesture;
  int _gestureSeq = 0;
  Size _touchSize = Size.zero;
  static bool _rememberedTouchpadMode = false;
  static double _rememberedPadSensitivity = 1;
  bool _suppressPointerActions = false;
  bool _touchpadMode = false;
  double _padSensitivity = 1;
  final Map<int, Offset> _padPointers = <int, Offset>{};
  _PadGesture? _pad;
  int _padId = 0;
  double _padPendingDx = 0;
  double _padPendingDy = 0;
  double _padPendingScroll = 0;
  String _padScrollAxis = 'y';
  bool _padSending = false;
  bool _padDragArmed = false;
  bool _padDragRequested = false;
  bool _padDragStarting = false;
  bool _padDragReady = false;
  bool _padDragRelease = false;
  Timer? _padTapTimer;
  Offset? _padLastTapPos;
  String? _feedback;
  Timer? _scopeWatch;
  late Set<QfrTouchAction> _visibleActions;
  bool _readingPaste = false;

  bool _has(QfrTouchAction action) =>
      _visibleActions.contains(action) && widget.gate.available(action);

  @override
  void initState() {
    super.initState();
    _visibleActions = QfrTouchAction.values
        .where(widget.gate.available)
        .toSet();
    _touchpadMode =
        _rememberedTouchpadMode &&
        _visibleActions.contains(QfrTouchAction.move);
    _padSensitivity = _rememberedPadSensitivity;
    if (_touchpadMode) _suppressPointerActions = true;
    if (_visibleActions.isNotEmpty) {
      _scopeWatch = Timer.periodic(const Duration(milliseconds: 250), (_) {
        _syncPermissions();
      });
    }
  }

  void _syncPermissions() {
    final retained = _visibleActions.where(widget.gate.available).toSet();
    if (retained.length == _visibleActions.length) return;
    if (!retained.contains(QfrTouchAction.key)) {
      _focus.unfocus();
      _text.clear();
    }
    if (!retained.contains(QfrTouchAction.doubleTap)) _tap2 = null;
    if (!retained.contains(QfrTouchAction.scroll)) {
      final g = _scrollGesture ?? _activeGesture;
      if (g != null) _stopScroll(g, 'permission-revoked');
    }
    if (!retained.contains(QfrTouchAction.move)) {
      _padCancel();
      _padDragArmed = false;
    }
    if (retained.isEmpty) {
      _scopeWatch?.cancel();
      _scopeWatch = null;
    }
    setState(() {
      _visibleActions = retained;
      _feedback = null;
    });
  }

  bool _checkInput() {
    if (_has(QfrTouchAction.key)) return true;
    _syncPermissions();
    return false;
  }

  @override
  void dispose() {
    _scopeWatch?.cancel();
    if (_pad != null || _touchpadMode) _padCancel();
    final active = _scrollGesture ?? _activeGesture;
    if (active != null) _stopScroll(active, 'disposed');
    _activeGesture = null;
    _scrollGesture = null;
    _sendingGesture = null;
    _focus.dispose();
    _text.dispose();
    super.dispose();
  }

  Future<void> _action(
    QfrTouchAction action,
    Map<String, Object> payload,
  ) async {
    if (action == QfrTouchAction.key && !_checkInput()) return;
    if (!_has(action)) return;
    final receipt = await widget.gate.send(action, payload);
    if (!mounted || !_has(action)) return;
    setState(() => _feedback = receipt == null ? '宿主未确认' : '宿主已确认');
    if (receipt?.editable == true &&
        action == QfrTouchAction.tap &&
        _checkInput()) {
      _focus.requestFocus();
    }
  }

  Future<void> _clipboard(QfrTouchAction action) async {
    if (!_has(action)) return;
    try {
      if (action == QfrTouchAction.paste) {
        if (_readingPaste || !widget.gate.canStart(action)) return;
        _readingPaste = true;
        try {
          final data = await Clipboard.getData(Clipboard.kTextPlain);
          if (!mounted || !_has(action) || !widget.gate.canStart(action)) {
            return;
          }
          final text = data?.text;
          if (text != null) await _action(action, {'text': text});
        } finally {
          _readingPaste = false;
        }
        return;
      }
      final result = await widget.gate.send(action, const {});
      if (!mounted || !_has(action)) return;
      if (result?.text case final text?) {
        await Clipboard.setData(ClipboardData(text: text));
        if (mounted && _has(action)) {
          setState(() => _feedback = '宿主已确认，文本已复制');
        }
      } else {
        setState(() => _feedback = '宿主未确认');
      }
    } catch (_) {
      if (mounted) setState(() => _feedback = '剪贴板操作未完成');
    }
  }

  void _stage(_TouchGesture g, String key, double value) {
    if (!value.isFinite) return;
    final stages = g.trace['stages'] as Map<String, double>;
    if (!stages.containsKey(key)) stages[key] = (value * 1000).round() / 1000;
  }

  void _finishGesture(_TouchGesture g, String reason) {
    final rec = g.trace;
    if (rec['finishedMs'] != null) return;
    rec['finishedMs'] = g.nowMs;
    rec['endReason'] = reason;
    rec['pendingUnits'] = g.desired.round() - g.emitted;
    _stage(g, 'downToFinishedMs', g.nowMs);
  }

  void _finishIfIdle(_TouchGesture g) {
    if (g.released &&
        !g.inertiaActive &&
        !g.inflight &&
        g.desired.round() == g.emitted) {
      _finishGesture(g, 'settled');
    }
  }

  void _stopScroll(_TouchGesture g, String reason) {
    if (g.cancelled) return;
    g.cancelled = true;
    g.inertiaActive = false;
    g.inertiaTimer?.cancel();
    g.inertiaTimer = null;
    if (identical(_scrollGesture, g)) _scrollGesture = null;
    if (identical(_activeGesture, g)) _activeGesture = null;
    _finishGesture(g, reason);
  }

  void _beginScroll(_TouchGesture g) {
    if (g.mode != 'pending' || g.cancelled) return;
    if (!_has(QfrTouchAction.scroll)) {
      g.mode = 'ignored';
      g.trace['mode'] = 'ignored';
      _suppressPointerActions = true;
      return;
    }
    final dx = g.last.dx - g.start.dx;
    final dy = g.last.dy - g.start.dy;
    g.mode = 'scroll';
    g.axis = dx.abs() > dy.abs() ? 'x' : 'y';
    final rec = g.trace;
    rec['mode'] = 'scroll';
    rec['axis'] = g.axis;
    rec['firstScrollCrossMs'] = g.nowMs;
    g.desired = -(g.axis == 'x' ? dx : dy);
    _suppressPointerActions = true;
    final prior = _scrollGesture;
    if (prior != null && !identical(prior, g)) _stopScroll(prior, 'superseded');
    _scrollGesture = g;
    unawaited(_pumpScroll(g));
  }

  Future<void> _pumpScroll(_TouchGesture g) async {
    if (g.cancelled ||
        g.failed ||
        g.mode != 'scroll' ||
        g.inflight ||
        g.waiting ||
        _sendingGesture != null) {
      return;
    }
    final delta = g.desired.round() - g.emitted;
    if (delta == 0) {
      _finishIfIdle(g);
      return;
    }
    final pending = widget.gate.pendingOperation;
    if (pending != null && _has(QfrTouchAction.scroll)) {
      g.waiting = true;
      await pending;
      g.waiting = false;
      if (mounted && identical(_scrollGesture, g) && !g.cancelled) {
        unawaited(_pumpScroll(g));
      }
      return;
    }
    if (!_has(QfrTouchAction.scroll) ||
        !widget.gate.canStart(QfrTouchAction.scroll)) {
      _stopScroll(g, 'scroll-unavailable');
      return;
    }
    final step = delta > 1200 ? 1200 : (delta < -1200 ? -1200 : delta);
    if (_touchSize.width <= 0 || _touchSize.height <= 0) {
      g.failed = true;
      _finishGesture(g, 'no-surface-size');
      return;
    }
    final x = (g.last.dx / _touchSize.width).clamp(0.0, 1.0).toDouble();
    final y = (g.last.dy / _touchSize.height).clamp(0.0, 1.0).toDouble();
    final rec = g.trace;
    if (rec['firstMoveEmitMs'] == null) {
      final t = g.nowMs;
      rec['firstMoveEmitMs'] = t;
      rec['firstMoveDelta'] = step;
      rec['axis'] = g.axis;
      _stage(g, 'downToFirstMoveEmitMs', t);
      final crossed = rec['firstScrollCrossMs'] as num?;
      if (crossed != null) {
        _stage(g, 'thresholdToFirstMoveEmitMs', t - crossed.toDouble());
      }
    }
    rec['scrollRequests'] = (rec['scrollRequests'] as int) + 1;
    rec['sentUnits'] = (rec['sentUnits'] as int) + step.abs();
    final payload = <String, Object>{'x': x, 'y': y, 'delta': step};
    if (g.axis == 'x') payload['axis'] = 'x';
    g.inflight = true;
    _sendingGesture = g;
    final rtt = Stopwatch()..start();
    final receipt = await widget.gate.send(
      QfrTouchAction.scroll,
      payload,
      stillCurrent: () => mounted && identical(_scrollGesture, g) && !g.cancelled,
    );
    final rttMs = rtt.elapsedMicroseconds / 1000.0;
    g.inflight = false;
    if (identical(_sendingGesture, g)) _sendingGesture = null;
    if (receipt != null) {
      g.emitted += step;
      rec['scrollAcks'] = (rec['scrollAcks'] as int) + 1;
      rec['ackedUnits'] = (rec['ackedUnits'] as int) + step.abs();
      if (rec['firstMoveReplyMs'] == null) {
        rec['firstMoveReplyMs'] = g.nowMs;
        rec['lastRoundTripMs'] = rttMs;
        _stage(g, 'firstMoveRoundTripMs', rttMs);
      }
    } else {
      rec['scrollFails'] = (rec['scrollFails'] as int) + 1;
      rec['lostUnits'] = (rec['lostUnits'] as int) + step.abs();
      g.failed = true;
      if (mounted && identical(_scrollGesture, g) && !g.cancelled) {
        _stopScroll(g, 'scroll-failed');
        if (_has(QfrTouchAction.scroll)) {
          setState(() => _feedback = '宿主未确认');
        }
      }
    }
    final current = _scrollGesture;
    if (current != null && !identical(current, g)) {
      unawaited(_pumpScroll(current));
    } else if (!g.cancelled) {
      unawaited(_pumpScroll(g));
    }
    _finishIfIdle(g);
  }

  void _startInertia(_TouchGesture g) {
    if (g.failed || g.cancelled || g.mode != 'scroll') return;
    final samples = g.samples;
    var velocity = 0.0;
    if (samples.length >= 2) {
      final first = samples.first;
      final last = samples.last;
      final dt = (last.at - first.at).inMicroseconds / 1000.0;
      if (dt >= 4 && dt <= 240) {
        final displacement = g.axis == 'x'
            ? last.position.dx - first.position.dx
            : last.position.dy - first.position.dy;
        velocity = -displacement / dt;
      }
    }
    if (!velocity.isFinite || velocity.abs() < 0.035) return;
    velocity = velocity.clamp(-2.4, 2.4).toDouble();
    g.inertiaActive = true;
    g.inertiaVelocity = velocity;
    g.inertiaLast = g.releaseAt;
    g.inertiaTimer = Timer.periodic(const Duration(milliseconds: 16), (timer) {
      if (!g.inertiaActive || g.cancelled || g.failed) {
        timer.cancel();
        g.inertiaTimer = null;
        return;
      }
      final now = g.clock.elapsed;
      var dt = (now - g.inertiaLast).inMicroseconds / 1000.0;
      if (dt < 0) dt = 0;
      if (dt > 40) dt = 40;
      g.inertiaLast = now;
      g.desired += g.inertiaVelocity * dt;
      g.inertiaVelocity *= math.exp(-dt / 200.0);
      if (g.inertiaVelocity.abs() < 0.02 ||
          (now - g.releaseAt).inMilliseconds > 1000) {
        g.inertiaActive = false;
        timer.cancel();
        g.inertiaTimer = null;
        unawaited(_pumpScroll(g));
        _finishIfIdle(g);
        return;
      }
      unawaited(_pumpScroll(g));
    });
  }

  void _onPointerDown(PointerDownEvent e) {
    if (_touchpadMode) {
      _padDown(e);
      return;
    }
    if (!_has(QfrTouchAction.tap) && !_has(QfrTouchAction.scroll)) return;
    final prior = _scrollGesture ?? _activeGesture;
    if (prior != null) _stopScroll(prior, 'superseded');
    final g = _TouchGesture(
      id: ++_gestureSeq,
      pointerId: e.pointer,
      start: e.localPosition,
    );
    _activeGesture = g;
    _suppressPointerActions = false;
    widget.onTrace?.call(g.trace);
  }

  void _onPointerMove(PointerMoveEvent e) {
    if (_touchpadMode) {
      _padMove(e);
      return;
    }
    final g = _activeGesture;
    if (g == null || e.pointer != g.pointerId || g.cancelled) return;
    final events = g.trace['events'] as Map<String, int>;
    events['pointermove'] = (events['pointermove'] as int) + 1;
    g.last = e.localPosition;
    final at = g.clock.elapsed;
    g.samples.add(_TouchSample(e.localPosition, at));
    while (g.samples.length > 1 &&
        (at - g.samples.first.at).inMilliseconds > 120) {
      g.samples.removeAt(0);
    }
    final dx = e.localPosition.dx - g.start.dx;
    final dy = e.localPosition.dy - g.start.dy;
    if (g.mode == 'pending') {
      if (math.max(dx.abs(), dy.abs()) >= 4) _beginScroll(g);
    } else if (g.mode == 'scroll') {
      g.desired = -(g.axis == 'x' ? dx : dy);
      if (g.inflight) {
        final rec = g.trace;
        rec['coalescedMoves'] = (rec['coalescedMoves'] as int) + 1;
      }
      unawaited(_pumpScroll(g));
    }
  }

  void _onPointerUp(PointerUpEvent e) {
    if (_touchpadMode) {
      _padUp(e);
      return;
    }
    final g = _activeGesture;
    if (g == null || e.pointer != g.pointerId) return;
    _activeGesture = null;
    final events = g.trace['events'] as Map<String, int>;
    events['pointerup'] = (events['pointerup'] as int) + 1;
    g.last = e.localPosition;
    g.released = true;
    g.releaseAt = g.clock.elapsed;
    g.samples.add(_TouchSample(e.localPosition, g.releaseAt));
    while (g.samples.length > 1 &&
        (g.releaseAt - g.samples.first.at).inMilliseconds > 120) {
      g.samples.removeAt(0);
    }
    final dx = e.localPosition.dx - g.start.dx;
    final dy = e.localPosition.dy - g.start.dy;
    if (g.mode == 'pending' && math.max(dx.abs(), dy.abs()) >= 4) {
      _beginScroll(g);
    }
    if (g.mode == 'scroll') {
      g.desired = -(g.axis == 'x' ? dx : dy);
      g.trace['fingerTargetAtRelease'] = g.desired.round();
      g.trace['ackedAtRelease'] = g.emitted;
      _startInertia(g);
      unawaited(_pumpScroll(g));
      _finishIfIdle(g);
    } else if (g.mode == 'ignored') {
      _finishGesture(g, 'ignored');
    }
  }

  void _onPointerCancel(PointerCancelEvent e) {
    if (_touchpadMode) {
      _padCancelPointer(e);
      return;
    }
    final g = _activeGesture;
    if (g == null || e.pointer != g.pointerId) return;
    final events = g.trace['events'] as Map<String, int>;
    events['pointercancel'] = (events['pointercancel'] as int) + 1;
    _activeGesture = null;
    _stopScroll(g, 'pointercancel');
  }

  void _padStage(Map<String, Object?> rec, String key, double value) {
    if (!value.isFinite) return;
    final stages = rec['stages'] as Map<String, double>;
    if (!stages.containsKey(key)) stages[key] = (value * 1000).round() / 1000;
  }

  void _padFinish(_PadGesture g, String reason) {
    final rec = g.trace;
    if (rec['finishedMs'] != null) return;
    rec['finishedMs'] = g.nowMs;
    rec['endReason'] = reason;
    rec['pendingDx'] = _padPendingDx.truncate();
    rec['pendingDy'] = _padPendingDy.truncate();
    rec['pendingScroll'] = _padPendingScroll.truncate();
    _padStage(rec, 'downToFinishedMs', g.nowMs);
  }

  Offset _padCenter() {
    final values = _padPointers.values.toList();
    return (values[0] + values[1]) / 2;
  }

  void _padFire(String name) {
    final action = QfrTouchAction.values.byName(name);
    final g = _pad;
    if (g == null || !_currentPad(g) || !_has(action)) return;
    if (!widget.gate.canStart(action)) {
      setState(() => _feedback = '点击未发送');
      return;
    }
    (g.trace['actions'] as List<String>).add(name);
    unawaited(
      widget.gate.send(action, {}, stillCurrent: () => _currentPad(g)).then((r) {
        if (!_currentPad(g) || !_has(action)) return;
        if (r == null) {
          setState(() => _feedback = '宿主未确认');
          return;
        }
        g.trace['actionsConfirmed'] =
            ((g.trace['actionsConfirmed'] as int?) ?? 0) + 1;
        setState(() => _feedback = '宿主已确认');
      }),
    );
  }

  bool _currentPad(_PadGesture g) =>
      mounted && _touchpadMode && !g.cancelled && identical(_pad, g);

  Future<void> _padPump() async {
    final g = _pad;
    if (g == null ||
        !_currentPad(g) ||
        g.waiting ||
        _padSending ||
        _padDragStarting) {
      return;
    }
    final pending = widget.gate.pendingOperation;
    if (pending != null) {
      g.waiting = true;
      await pending;
      g.waiting = false;
      if (_currentPad(g)) unawaited(_padPump());
      return;
    }
    if (_padDragRequested) {
      if (g.released || !widget.gate.canStart(QfrTouchAction.leftDown)) {
        _padCancel();
        return;
      }
      _padDragStarting = true;
      setState(() {});
      final down = await widget.gate.send(
        QfrTouchAction.leftDown,
        {},
        stillCurrent: () => _currentPad(g) && !g.released,
      );
      if (!_currentPad(g)) return;
      if (down == null) {
        _padCancel();
        setState(() => _feedback = '宿主未确认');
        return;
      }
      _padDragStarting = false;
      _padDragRequested = false;
      _padDragReady = true;
      setState(() {});
    }
    final rec = g.trace;
    final dxi = _padPendingDx.truncate();
    final dyi = _padPendingDy.truncate();
    if (dxi != 0 || dyi != 0) {
      if (!widget.gate.canStart(QfrTouchAction.move)) {
        _padCancel();
        return;
      }
      final dx = dxi.clamp(-1200, 1200).toInt();
      final dy = dyi.clamp(-1200, 1200).toInt();
      if (dx == 0 && dy == 0) return;
      _padPendingDx -= dx;
      _padPendingDy -= dy;
      _padSending = true;
      final t = g.nowMs;
      if (rec['firstMoveEmitMs'] == null) {
        rec['firstMoveEmitMs'] = t;
        rec['firstMoveDelta'] = <int>[dx, dy];
        _padStage(rec, 'downToFirstMoveEmitMs', t);
      }
      rec['moveRequests'] = (rec['moveRequests'] as int) + 1;
      rec['sentDx'] = (rec['sentDx'] as int) + dx;
      rec['sentDy'] = (rec['sentDy'] as int) + dy;
      final r = await widget.gate.send(
        QfrTouchAction.move,
        {'dx': dx, 'dy': dy},
        stillCurrent: () => _currentPad(g),
      );
      if (!_currentPad(g)) return;
      _padSending = false;
      if (r != null) {
        rec['moveAcks'] = (rec['moveAcks'] as int) + 1;
        rec['ackedDx'] = (rec['ackedDx'] as int) + dx;
        rec['ackedDy'] = (rec['ackedDy'] as int) + dy;
        if (rec['firstMoveReplyMs'] == null) {
          rec['firstMoveReplyMs'] = g.nowMs;
          _padStage(
            rec,
            'firstMoveRoundTripMs',
            (rec['firstMoveReplyMs'] as num).toDouble() -
                (rec['firstMoveEmitMs'] as num).toDouble(),
          );
        }
      } else {
        rec['moveFails'] = (rec['moveFails'] as int) + 1;
        rec['lostDx'] = (rec['lostDx'] as int) + dx;
        rec['lostDy'] = (rec['lostDy'] as int) + dy;
        _padCancel();
        setState(() => _feedback = '宿主未确认');
        return;
      }
      await _padPump();
      return;
    }
    final scrollNow = _padPendingScroll.truncate();
    if (scrollNow != 0) {
      if (!widget.gate.canStart(QfrTouchAction.scroll)) {
        _padCancel();
        return;
      }
      final d = scrollNow.clamp(-1200, 1200).toInt();
      if (d == 0) return;
      _padPendingScroll -= d;
      _padSending = true;
      if (rec['firstScrollEmitMs'] == null) {
        rec['firstScrollEmitMs'] = g.nowMs;
        rec['firstScrollDelta'] = d;
        _padStage(rec, 'downToFirstScrollEmitMs', g.nowMs);
      }
      rec['scrollRequests'] = (rec['scrollRequests'] as int) + 1;
      rec['sentScroll'] = (rec['sentScroll'] as int) + d.abs();
      final payload = <String, Object>{'x': 0.5, 'y': 0.5, 'delta': d};
      if (_padScrollAxis == 'x') payload['axis'] = 'x';
      final r = await widget.gate.send(
        QfrTouchAction.scroll,
        payload,
        stillCurrent: () => _currentPad(g),
      );
      if (!_currentPad(g)) return;
      _padSending = false;
      if (r != null) {
        rec['scrollAcks'] = (rec['scrollAcks'] as int) + 1;
        rec['ackedScroll'] = (rec['ackedScroll'] as int) + d.abs();
      } else {
        rec['scrollFails'] = (rec['scrollFails'] as int) + 1;
        _padCancel();
        setState(() => _feedback = '宿主未确认');
        return;
      }
      await _padPump();
      return;
    }
    if (_padDragRelease && _padDragReady) {
      _padDragRelease = false;
      _padDragReady = false;
      _padSending = true;
      final up = await widget.gate.send(QfrTouchAction.leftUp, {});
      if (!_currentPad(g)) return;
      _padSending = false;
      if (up == null) {
        _padFinish(g, 'release-unconfirmed');
        setState(() => _feedback = '宿主未确认松键');
        return;
      }
      setState(() {});
      await _padPump();
      return;
    }
    if (g.released &&
        _padPointers.isEmpty &&
        !_padSending &&
        !_padDragStarting) {
      _padFinish(g, 'settled');
    }
  }

  void _padDown(PointerDownEvent e) {
    if (!_touchpadMode || _padPointers.length >= 2) return;
    if (_padPointers.isNotEmpty && _pad?.dragGesture == true) {
      _padCancel();
      setState(() {});
      return;
    }
    if (_padPointers.isEmpty && _pad != null) {
      // Carry only the double-tap candidate across gestures. Unsent motion
      // and late completions always belong to the previous gesture.
      final candidate = _padTapTimer != null ? _padLastTapPos : null;
      _padCancel();
      _padLastTapPos = candidate;
    }
    _padPointers[e.pointer] = e.localPosition;
    if (_padPointers.length == 1) {
      final g = _PadGesture(e.localPosition);
      g.last = e.localPosition;
      g.sens = _padSensitivity;
      g.dragGesture = _padDragArmed;
      _padId++;
      g.trace['id'] = _padId;
      _pad = g;
      widget.onPadTrace?.call(g.trace);
      if (g.dragGesture) {
        _padDragArmed = false;
        _padDragRequested = true;
        _padDragRelease = false;
        unawaited(_padPump());
        return;
      }
      g.holdTimer = Timer(const Duration(milliseconds: 500), () {
        if (_pad != g ||
            g.released ||
            g.mode != 'pending' ||
            _padPointers.length != 1) {
          return;
        }
        g.long = true;
        g.mode = 'right';
        g.trace['mode'] = 'right';
        _padFire('rightClick');
      });
    } else if (_padPointers.length == 2) {
      final g = _pad;
      if (g == null || g.long) return;
      g.holdTimer?.cancel();
      g.holdTimer = null;
      g.mode = 'two';
      g.trace['mode'] = 'two';
      final twoEvents = g.trace['events'] as Map<String, int>;
      twoEvents['twoFingerDown'] = (twoEvents['twoFingerDown'] as int) + 1;
      g.twoStartCenter = _padCenter();
      g.lastCenter = g.twoStartCenter;
    }
  }

  void _padMove(PointerMoveEvent e) {
    if (!_touchpadMode || !_padPointers.containsKey(e.pointer)) return;
    _padPointers[e.pointer] = e.localPosition;
    final g = _pad;
    if (g == null || g.released) return;
    final events = g.trace['events'] as Map<String, int>;
    events['pointermove'] = (events['pointermove'] as int) + 1;
    if (_padPointers.length == 1 &&
        g.mode != 'two' &&
        g.mode != 'twoScroll' &&
        g.mode != 'right') {
      final dx = e.localPosition.dx - g.start.dx;
      final dy = e.localPosition.dy - g.start.dy;
      if (g.mode == 'pending') {
        if (math.max(dx.abs(), dy.abs()) >= 3) {
          g.mode = 'move';
          g.moved = true;
          g.trace['mode'] = 'move';
          g.holdTimer?.cancel();
          g.holdTimer = null;
          _padPendingDx += dx * g.sens;
          _padPendingDy += dy * g.sens;
        }
      } else if (g.mode == 'move') {
        _padPendingDx += (e.localPosition.dx - g.last.dx) * g.sens;
        _padPendingDy += (e.localPosition.dy - g.last.dy) * g.sens;
      }
      g.last = e.localPosition;
      if (g.mode == 'move') unawaited(_padPump());
    } else if (_padPointers.length == 2 &&
        (g.mode == 'two' || g.mode == 'twoScroll')) {
      final c = _padCenter();
      if (g.mode == 'two') {
        final dx = c.dx - (g.twoStartCenter?.dx ?? c.dx);
        final dy = c.dy - (g.twoStartCenter?.dy ?? c.dy);
        if (math.max(dx.abs(), dy.abs()) >= 3) {
          g.mode = 'twoScroll';
          g.twoMoved = true;
          g.axis = dx.abs() > dy.abs() ? 'x' : 'y';
          g.trace['mode'] = 'twoScroll';
          g.trace['axis'] = g.axis;
          g.lastCenter = g.twoStartCenter;
          _padScrollAxis = g.axis!;
          _padPendingScroll += -(g.axis == 'x' ? dx : dy) * g.sens;
        }
      } else {
        final dx = c.dx - (g.lastCenter?.dx ?? c.dx);
        final dy = c.dy - (g.lastCenter?.dy ?? c.dy);
        _padPendingScroll += -(g.axis == 'x' ? dx : dy) * g.sens;
      }
      g.lastCenter = c;
      if (g.mode == 'twoScroll') {
        _padScrollAxis = g.axis!;
        unawaited(_padPump());
      }
    }
  }

  void _padUp(PointerUpEvent e) {
    if (!_touchpadMode || !_padPointers.containsKey(e.pointer)) return;
    _padPointers.remove(e.pointer);
    final g = _pad;
    if (g == null) return;
    final events = g.trace['events'] as Map<String, int>;
    events['pointerup'] = (events['pointerup'] as int) + 1;
    if (g.mode == 'two' || g.mode == 'twoScroll') {
      if (_padPointers.isNotEmpty) return;
      if (g.mode == 'two' && !g.twoMoved && !g.cancelled) {
        g.trace['mode'] = 'right';
        g.trace['action'] = 'rightClick';
        _padFire('rightClick');
      }
      g.released = true;
      unawaited(_padPump());
      return;
    }
    if (_padPointers.isNotEmpty) return;
    g.holdTimer?.cancel();
    g.holdTimer = null;
    if (g.mode == 'pending' && !g.long && !g.dragGesture) {
      final lastTap = _padLastTapPos;
      if (lastTap != null &&
          (e.localPosition - lastTap).distance <= 20) {
        _padLastTapPos = null;
        g.trace['action'] = 'doubleClick';
        g.trace['mode'] = 'doubleClick';
        _padFire('doubleClick');
      } else {
        _padLastTapPos = e.localPosition;
        g.trace['action'] = 'click-scheduled';
        _padTapTimer = Timer(const Duration(milliseconds: 350), () {
          _padTapTimer = null;
          _padLastTapPos = null;
          _padFire('click');
        });
      }
    }
    if (g.dragGesture) _padDragRelease = true;
    g.released = true;
    unawaited(_padPump());
  }

  void _padCancelPointer(PointerCancelEvent e) {
    if (!_padPointers.containsKey(e.pointer)) return;
    _padPointers.remove(e.pointer);
    final g = _pad;
    if (g == null) return;
    final events = g.trace['events'] as Map<String, int>;
    events['pointercancel'] = (events['pointercancel'] as int) + 1;
    _padCancel();
    if (g.dragGesture) setState(() {});
  }

  void _padCancel() {
    final g = _pad;
    g?.holdTimer?.cancel();
    if (g != null && g.trace['finishedMs'] == null) {
      _padFinish(g, 'cancelled');
    }
    if (g != null) g.cancelled = true;
    if (_padDragReady || _padDragStarting) widget.gate.releasePointer();
    _padDragReady = false;
    _padPointers.clear();
    _pad = null;
    _padPendingDx = 0;
    _padPendingDy = 0;
    _padPendingScroll = 0;
    _padSending = false;
    _padDragRelease = false;
    _padDragStarting = false;
    _padDragRequested = false;
    _padTapTimer?.cancel();
    _padTapTimer = null;
    _padLastTapPos = null;
  }

  void _toggleTouchpad() {
    if (!_touchpadMode) {
      if (_activeGesture != null) _stopScroll(_activeGesture!, 'mode-change');
      if (_scrollGesture != null) _stopScroll(_scrollGesture!, 'mode-change');
      _touchpadMode = true;
      _suppressPointerActions = true;
      _padDragArmed = false;
    } else {
      _padCancel();
      _touchpadMode = false;
      _suppressPointerActions = false;
    }
    _rememberedTouchpadMode = _touchpadMode;
    setState(() {});
  }

  @override
  void didUpdateWidget(covariant QfrNativeTouchSurface oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.image, widget.image)) {
      final g = _scrollGesture;
      if (g != null) {
        final rec = g.trace;
        if (rec['firstMoveEmitMs'] != null &&
            rec['firstFrameAfterMoveMs'] == null) {
          final t = g.nowMs;
          rec['firstFrameAfterMoveMs'] = t;
          final first = rec['firstMoveEmitMs'] as num;
          _stage(g, 'firstMoveToFirstFrameMs', t - first.toDouble());
          _stage(g, 'downToFirstFrameMs', t);
        }
      }
      final pg = _pad;
      if (pg != null) {
        final rec = pg.trace;
        if (rec['firstMoveEmitMs'] != null &&
            rec['firstFrameAfterMoveMs'] == null) {
          final t = pg.nowMs;
          rec['firstFrameAfterMoveMs'] = t;
          final first = rec['firstMoveEmitMs'] as num;
          _padStage(rec, 'firstMoveToFirstFrameMs', t - first.toDouble());
          _padStage(rec, 'downToFirstFrameMs', t);
        }
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final canInput = _has(QfrTouchAction.key);
    final previewMaxHeight = MediaQuery.sizeOf(context).height * 0.6;
    return Column(
      children: [
        ConstrainedBox(
          constraints: BoxConstraints(maxHeight: previewMaxHeight),
          child: AspectRatio(
            aspectRatio: widget.image.width / widget.image.height,
            child: LayoutBuilder(
              builder: (context, bounds) {
                _touchSize = bounds.biggest;
                Map<String, Object> position(Offset offset) => {
                  'x': (offset.dx / bounds.maxWidth).clamp(0.0, 1.0),
                  'y': (offset.dy / bounds.maxHeight).clamp(0.0, 1.0),
                };
                return Listener(
                  key: const ValueKey('qfr-native-scroll-listener'),
                  behavior: HitTestBehavior.opaque,
                  onPointerDown: !_has(QfrTouchAction.tap) &&
                          !_has(QfrTouchAction.scroll)
                      ? null
                      : _onPointerDown,
                  onPointerMove: !_has(QfrTouchAction.scroll)
                      ? null
                      : _onPointerMove,
                  onPointerUp: !_has(QfrTouchAction.tap) &&
                          !_has(QfrTouchAction.scroll)
                      ? null
                      : _onPointerUp,
                  onPointerCancel: !_has(QfrTouchAction.tap) &&
                          !_has(QfrTouchAction.scroll)
                      ? null
                      : _onPointerCancel,
                  child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTapUp: !_has(QfrTouchAction.tap)
                      ? null
                      : (d) {
                          if (_suppressPointerActions) return;
                          unawaited(
                            _action(
                              QfrTouchAction.tap,
                              position(d.localPosition),
                            ),
                          );
                        },
                  onDoubleTapDown: !_has(QfrTouchAction.doubleTap)
                      ? null
                      : (d) {
                          if (_suppressPointerActions) return;
                          _tap2 = d.localPosition;
                        },
                  onDoubleTap: !_has(QfrTouchAction.doubleTap)
                      ? null
                      : () {
                          if (_suppressPointerActions) return;
                          final tap = _tap2;
                          _tap2 = null;
                          if (tap != null) {
                            unawaited(
                              _action(QfrTouchAction.doubleTap, position(tap)),
                            );
                          }
                        },
                  onDoubleTapCancel: !_has(QfrTouchAction.doubleTap)
                      ? null
                      : () => _tap2 = null,
                  onLongPressStart: !_has(QfrTouchAction.right)
                      ? null
                      : (d) {
                          if (_suppressPointerActions) return;
                          _suppressPointerActions = true;
                          _activeGesture?.mode = 'ignored';
                          unawaited(
                            _action(
                              QfrTouchAction.right,
                              position(d.localPosition),
                            ),
                          );
                        },
                  child: RawImage(
                    key: const ValueKey('qfr-native-first-frame'),
                    image: widget.image,
                    fit: BoxFit.fill,
                  ),
                ));
              },
            ),
          ),
        ),
        if (canInput)
          TextField(
            focusNode: _focus,
            controller: _text,
            onChanged: (_) {
              _checkInput();
            },
            decoration: const InputDecoration(labelText: '远端文字输入'),
          ),
        Wrap(
          children: [
            TextButton(
              key: const ValueKey('qfr-touchpad-toggle'),
              onPressed: _toggleTouchpad,
              child: Text(_touchpadMode ? '触控板：开' : '触控板：关'),
            ),
            if (_touchpadMode) ...[
              TextButton(
                key: const ValueKey('qfr-touchpad-drag'),
                onPressed: () {
                  setState(() {
                    _padDragArmed = !_padDragArmed;
                  });
                },
                child: Text(
                  _padDragStarting || _padDragReady
                      ? '拖拽：按住中'
                      : _padDragArmed
                      ? '拖拽：待命'
                      : '拖拽：关',
                ),
              ),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('灵敏度 ${_padSensitivity.toStringAsFixed(1)}'),
                  SizedBox(
                    width: 140,
                    child: Slider(
                      key: const ValueKey('qfr-touchpad-sensitivity'),
                      value: _padSensitivity,
                      min: 0.4,
                      max: 3,
                      divisions: 26,
                      onChanged: (v) {
                        setState(() {
                          _padSensitivity = v;
                          _rememberedPadSensitivity = v;
                        });
                      },
                    ),
                  ),
                ],
              ),
              const Text('触控板已开启：单指移动 · 轻点左键 · 长按/双指轻点右键 · 双指滑动滚轮'),
            ],
            if (canInput)
              TextButton(
                onPressed: () {
                  if (_checkInput()) _focus.requestFocus();
                },
                child: const Text('键盘'),
              ),
            if (canInput)
              TextButton(
                onPressed: () {
                  if (_text.text.isNotEmpty) {
                    unawaited(
                      _action(QfrTouchAction.key, {'text': _text.text}),
                    );
                  }
                },
                child: const Text('发送文字'),
              ),
            if (_has(QfrTouchAction.copy))
              TextButton(
                onPressed: () => unawaited(_clipboard(QfrTouchAction.copy)),
                child: const Text('复制电脑文本'),
              ),
            if (_has(QfrTouchAction.paste))
              TextButton(
                onPressed: () => unawaited(_clipboard(QfrTouchAction.paste)),
                child: const Text('粘贴到电脑'),
              ),
          ],
        ),
        if (_feedback case final feedback?)
          Semantics(liveRegion: true, child: Text(feedback)),
      ],
    );
  }
}
