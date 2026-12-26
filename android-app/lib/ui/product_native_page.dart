import 'dart:async';
import 'dart:collection';
import 'dart:io' show SocketException;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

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
  ({QfrNativeOpen open, Object proof, Duration firstAt})? _park;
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
        _view != null) {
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
      () => _end(attempt, watchdogExpired: true),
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
      _frames = QfrNativeFrames.parse(lease.bytes)
          .asyncMap((frame) async {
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
                _touch = _composeTouch(attempt, lease);
                if (!_mayView(attempt)) return;
              }
              _status = _touch == null ? '正在查看实时画面（只读）' : '正在查看实时画面';
              oldImage?.dispose();
              _refresh();
            },
            onError: (Object error, StackTrace stack) =>
                _end(attempt, failed: true),
            onDone: () => _end(attempt),
            cancelOnError: true,
          );
    } on SocketException {
      _end(attempt, failed: true, openingNetworkError: true);
    } catch (_) {
      _end(attempt, failed: true);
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
      if (_stopTouchWatch == null &&
          active != null &&
          proof != null &&
          firstAt != null &&
          _spentProofs.length < 64 &&
          !_spentProofs.contains(proof) &&
          _binding.sameLiveLogin(active.login)) {
        _park = (open: active, proof: proof, firstAt: firstAt);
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
      final last = _park;
      _park = null;
      if (last != null) {
        if (_clock.elapsed - last.firstAt < const Duration(seconds: 90) &&
            identical(last.open.login, _login) &&
            _binding.sameLiveLogin(last.open.login) &&
            _devices.any(last.open.device.sameScope) &&
            _spentProofs.add(last.proof)) {
          unawaited(_begin(last.open.device, proof: last.proof));
        } else {
          _stopTransport(last.open, preserve: false);
          _status = '无法恢复旧画面，可重新选择设备';
        }
      }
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
    final enabled = _view == null && !_loadingPage;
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
      child: ListTile(
        title: Text(device.label),
        subtitle: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(identifier),
            if (nameHint != null) Text(nameHint),
            if (blockedHint != null) Text(blockedHint),
            if (returnHint != null) Text(returnHint),
          ],
        ),
        enabled: enabled,
        onTap: open,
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
                tooltip: '退出登录',
                style: IconButton.styleFrom(
                  minimumSize: const Size.square(48),
                  visualDensity: VisualDensity.standard,
                ),
                icon: const Icon(Icons.logout),
              )
            else
              TextButton(onPressed: _logout, child: const Text('退出登录')),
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
                          child: OutlinedButton(
                            style: OutlinedButton.styleFrom(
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
                              '退出并返回登录',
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
                  child: Text('当前显示 ${_devices.length} 台，不是账号设备总数，也不代表套餐名额。'),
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
                    onPressed: _loadingPage || _view != null ? null : _nextPage,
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
  });
  final ui.Image image;
  final QfrTouchGate gate;

  @override
  State<QfrNativeTouchSurface> createState() => _TouchSurfaceState();
}

final class _TouchSurfaceState extends State<QfrNativeTouchSurface> {
  final _focus = FocusNode();
  final _text = TextEditingController();
  Offset? _tap2;
  Offset _pendingScroll = Offset.zero;
  Map<String, Object>? _scrollAt;
  Offset _lastPointerLocal = Offset.zero;
  Offset _scrollVelocity = Offset.zero;
  int? _scrollPointer;
  int _lastMoveUs = 0;
  bool _scrollDragging = false;
  bool _longPressConsumed = false;
  bool _scrollSending = false;
  Timer? _inertiaTimer;
  // ---- Opt-in touchpad mode (relative pointer, clicks, two-finger wheel, drag) ----
  bool _touchpadMode = false;
  double _padSensitivity = 1.0;
  bool _padDragArmed = false;
  final Map<int, Offset> _padPointers = <int, Offset>{};
  int _padStartedUs = 0;
  bool _padMoved = false;
  bool _padLong = false;
  bool _padTwo = false;
  bool _padTwoMoved = false;
  Offset _padAvgStart = Offset.zero;
  Offset _padAvgLast = Offset.zero;
  Offset _padLastSingle = Offset.zero;
  Timer? _padLongTimer;
  Timer? _padTapTimer;
  int _padLastTapUs = -100000000;
  Offset _padLastTapPos = Offset.zero;
  bool _padDragPressed = false;
  bool _padDownOutstanding = false;
  final List<Map<String, Object>> _padQueue = <Map<String, Object>>[];
  double _padPendingX = 0;
  double _padPendingY = 0;
  bool _padSending = false;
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
    if (_visibleActions.isNotEmpty) {
      _scopeWatch = Timer.periodic(const Duration(milliseconds: 250), (_) {
        _syncPermissions();
      });
    }
    unawaited(_loadPadPrefs());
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
      _pendingScroll = Offset.zero;
      _scrollPointer = null;
      _scrollDragging = false;
      _inertiaTimer?.cancel();
      _inertiaTimer = null;
    }
    if (_touchpadMode &&
        (!retained.contains(QfrTouchAction.move) ||
            !retained.contains(QfrTouchAction.down) ||
            !retained.contains(QfrTouchAction.up))) {
      _padForceRelease();
      _padTapTimer?.cancel();
      _padTapTimer = null;
      _padLastTapUs = -100000000;
      _padClearInteraction();
      _touchpadMode = false;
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
    final held = _padDragPressed || _padDownOutstanding;
    _padTapTimer?.cancel();
    _padForceRelease();
    _padLongTimer?.cancel();
    if (held) {
      unawaited(widget.gate.send(QfrTouchAction.up, const <String, Object>{}).then((_) {}).catchError((Object _) {}));
    }
    _inertiaTimer?.cancel();
    _scopeWatch?.cancel();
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

  Future<void> _pumpScroll() async {
    if (_scrollSending || !mounted || !_has(QfrTouchAction.scroll)) return;
    _scrollSending = true;
    try {
      while (mounted &&
          _has(QfrTouchAction.scroll) &&
          _pendingScroll.distance >= 0.5) {
        if (widget.gate.canStart(QfrTouchAction.scroll) != true) {
          await Future<void>.delayed(const Duration(milliseconds: 8));
          continue;
        }
        final dx = (-_pendingScroll.dx).round().clamp(-1200, 1200);
        final dy = (-_pendingScroll.dy).round().clamp(-1200, 1200);
        _pendingScroll = Offset.zero;
        if (dx == 0 && dy == 0) break;
        final at = _scrollAt;
        if (at == null) break;
        final payload = <String, Object>{...at, 'delta': dy};
        if (dx != 0) payload['dx'] = dx;
        await widget.gate.send(QfrTouchAction.scroll, payload);
      }
    } finally {
      _scrollSending = false;
    }
  }

  void _startScrollInertia() {
    _inertiaTimer?.cancel();
    var velocity = _scrollVelocity;
    if (velocity.distance < 0.06) return;
    _inertiaTimer = Timer.periodic(const Duration(milliseconds: 16), (timer) {
      if (!mounted || !_has(QfrTouchAction.scroll)) {
        timer.cancel();
        _inertiaTimer = null;
        return;
      }
      _pendingScroll += velocity * 16.0;
      velocity = velocity * 0.9;
      if (velocity.distance < 0.03) {
        timer.cancel();
        _inertiaTimer = null;
      }
      unawaited(_pumpScroll());
    });
  }

  // ---- Touchpad mode: relative pointer, click/double/right, two-finger wheel, drag ----
  bool _padAllowed() =>
      _has(QfrTouchAction.move) &&
      _has(QfrTouchAction.down) &&
      _has(QfrTouchAction.up);

  Offset _padAverage() {
    var x = 0.0, y = 0.0;
    for (final p in _padPointers.values) {
      x += p.dx;
      y += p.dy;
    }
    return Offset(x / _padPointers.length, y / _padPointers.length);
  }

  void _padClearInteraction() {
    _padLongTimer?.cancel();
    _padLongTimer = null;
    _padPointers.clear();
    _padMoved = false;
    _padLong = false;
    _padTwo = false;
    _padTwoMoved = false;
    _padAvgStart = Offset.zero;
    _padAvgLast = Offset.zero;
    _padLastSingle = Offset.zero;
    _padDragPressed = false;
    _padDownOutstanding = false;
    _padPendingX = 0;
    _padPendingY = 0;
  }

  void _padForceRelease() {
    if (_padDragPressed || _padDownOutstanding) {
      _padPendingX = 0;
      _padPendingY = 0;
      _padQueue.add(<String, Object>{
        'action': QfrTouchAction.up,
        'payload': const <String, Object>{},
      });
      _padDragPressed = false;
      _padDragArmed = false;
      unawaited(_padPump());
    }
  }

  Future<void> _padPump() async {
    if (_padSending) return;
    _padSending = true;
    try {
      while (mounted) {
        late QfrTouchAction action;
        var payload = const <String, Object>{};
        if (_padQueue.isNotEmpty) {
          final item = _padQueue.first;
          final a = item['action']! as QfrTouchAction;
          if (!_has(a)) {
            _padQueue.removeAt(0);
            if (a == QfrTouchAction.up) _padDownOutstanding = false;
            continue;
          }
          if (widget.gate.canStart(a) != true) {
            await Future<void>.delayed(const Duration(milliseconds: 8));
            continue;
          }
          _padQueue.removeAt(0);
          action = a;
          payload = item['payload']! as Map<String, Object>;
        } else if (_padPendingX.abs() >= 0.5 || _padPendingY.abs() >= 0.5) {
          if (!_has(QfrTouchAction.move)) {
            _padPendingX = 0;
            _padPendingY = 0;
            break;
          }
          var dx = _padPendingX.round();
          var dy = _padPendingY.round();
          if (dx == 0 && dy == 0) break;
          _padPendingX -= dx;
          _padPendingY -= dy;
          dx = dx.clamp(-2000, 2000).toInt();
          dy = dy.clamp(-2000, 2000).toInt();
          if (dx == 0 && dy == 0) continue;
          if (widget.gate.canStart(QfrTouchAction.move) != true) {
            _padPendingX += dx;
            _padPendingY += dy;
            await Future<void>.delayed(const Duration(milliseconds: 8));
            continue;
          }
          action = QfrTouchAction.move;
          payload = <String, Object>{'dx': dx, 'dy': dy};
        } else {
          break;
        }
        final chosen = action;
        QfrTouchReceipt? reply;
        try {
          reply = await widget.gate.send(chosen, Map<String, Object>.unmodifiable(payload));
        } catch (_) {}
        if (chosen != QfrTouchAction.move && mounted) {
          setState(() => _feedback = reply == null ? '宿主未确认' : '宿主已确认');
        }
        if (chosen == QfrTouchAction.down && reply != null) {
          _padDownOutstanding = true;
        }
        if (chosen == QfrTouchAction.up) _padDownOutstanding = false;
      }
    } finally {
      _padSending = false;
      if (mounted &&
          (_padQueue.isNotEmpty ||
              _padPendingX.abs() >= 0.5 ||
              _padPendingY.abs() >= 0.5)) {
        Timer.run(() {
          unawaited(_padPump());
        });
      }
    }
  }

  void _setTouchpadMode(bool next) {
    if (next && !_padAllowed()) next = false;
    if (next == _touchpadMode) return;
    _padForceRelease();
    _padTapTimer?.cancel();
    _padTapTimer = null;
    _padLastTapUs = -100000000;
    _padClearInteraction();
    setState(() {
      _touchpadMode = next;
      if (!_touchpadMode) _padDragArmed = false;
    });
    unawaited(_savePadPrefs());
  }

  Future<void> _loadPadPrefs() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!mounted) return;
      final mode = prefs.getBool('qf.touchpad.mode');
      final sensitivity = prefs.getDouble('qf.touchpad.sensitivity');
      if (mode == null && sensitivity == null) return;
      setState(() {
        if (mode != null) _touchpadMode = mode && _padAllowed();
        if (sensitivity != null) {
          _padSensitivity = sensitivity.clamp(0.25, 3.0).toDouble();
        }
      });
    } catch (_) {}
  }

  Future<void> _savePadPrefs() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool('qf.touchpad.mode', _touchpadMode);
      await prefs.setDouble('qf.touchpad.sensitivity', _padSensitivity);
    } catch (_) {}
  }

  void _setPadSensitivity(double value) {
    setState(() => _padSensitivity = value.clamp(0.25, 3.0).toDouble());
    unawaited(_savePadPrefs());
  }

  void _padDown(PointerDownEvent e) {
    if (!_padAllowed() || _padPointers.length >= 2) return;
    final nowUs = e.timeStamp.inMicroseconds;
    if (_padPointers.isEmpty) _padStartedUs = nowUs;
    _padPointers[e.pointer] = e.localPosition;
    if (_padPointers.length == 1) {
      _padAvgStart = e.localPosition;
      _padAvgLast = e.localPosition;
      _padLastSingle = e.localPosition;
      _padTapTimer?.cancel();
      _padTapTimer = null;
      _padMoved = false;
      _padLong = false;
      _padTwo = false;
      _padTwoMoved = false;
      if (_padDragArmed) {
        _padLastTapUs = -100000000;
        _padDragPressed = true;
        _padDownOutstanding = false;
        _padPendingX = 0;
        _padPendingY = 0;
        _padQueue.add(<String, Object>{
          'action': QfrTouchAction.down,
          'payload': const <String, Object>{},
        });
        unawaited(_padPump());
        return;
      }
      _padLongTimer?.cancel();
      _padLongTimer = Timer(const Duration(milliseconds: 450), () {
        if (mounted &&
            _touchpadMode &&
            _padPointers.length == 1 &&
            !_padMoved &&
            !_padTwo) {
          _padLong = true;
          _padLastTapUs = -100000000;
          _padQueue.add(<String, Object>{
            'action': QfrTouchAction.rclick,
            'payload': const <String, Object>{},
          });
          unawaited(_padPump());
        }
      });
    } else if (_padPointers.length == 2) {
      _padLongTimer?.cancel();
      _padLongTimer = null;
      _padTapTimer?.cancel();
      _padTapTimer = null;
      _padLastTapUs = -100000000;
      _padTwo = true;
      _padTwoMoved = false;
      _padAvgStart = _padAverage();
      _padAvgLast = _padAvgStart;
    }
  }

  void _padMove(PointerMoveEvent e) {
    if (!_padPointers.containsKey(e.pointer) || !_padAllowed()) return;
    _padPointers[e.pointer] = e.localPosition;
    if (_padTwo) {
      if (_padPointers.length != 2) return;
      final cur = _padAverage();
      if (!_padTwoMoved && (cur - _padAvgStart).distance < 3) return;
      _padTwoMoved = true;
      final dx = -(cur.dx - _padAvgLast.dx);
      final dy = -(cur.dy - _padAvgLast.dy);
      _padAvgLast = cur;
      final ax = dx.round().clamp(-1200, 1200).toInt();
      final ay = dy.round().clamp(-1200, 1200).toInt();
      if (ax != 0 || ay != 0) {
        final payload = <String, Object>{'delta': ay, 'dx': ax};
        _padQueue.add(<String, Object>{
          'action': QfrTouchAction.wheel,
          'payload': payload,
        });
        unawaited(_padPump());
      }
      return;
    }
    if (_padPointers.length != 1 || _padLong) return;
    final p = _padPointers[e.pointer]!;
    if (_padDragPressed) {
      _padLastTapUs = -100000000;
      final dx = (p.dx - _padLastSingle.dx) * _padSensitivity;
      final dy = (p.dy - _padLastSingle.dy) * _padSensitivity;
      _padLastSingle = p;
      if (dx != 0 || dy != 0) {
        _padPendingX += dx;
        _padPendingY += dy;
        unawaited(_padPump());
      }
      return;
    }
    if (!_padMoved && (p - _padAvgStart).distance < 3) return;
    _padMoved = true;
    _padLastTapUs = -100000000;
    _padLongTimer?.cancel();
    _padLongTimer = null;
    final dx = (p.dx - _padLastSingle.dx) * _padSensitivity;
    final dy = (p.dy - _padLastSingle.dy) * _padSensitivity;
    _padLastSingle = p;
    if (dx != 0 || dy != 0) {
      _padPendingX += dx;
      _padPendingY += dy;
      unawaited(_padPump());
    }
  }

  void _padUp(PointerUpEvent e) {
    final p = _padPointers[e.pointer];
    if (p == null) return;
    _padPointers.remove(e.pointer);
    final nowUs = e.timeStamp.inMicroseconds;
    if (_padTwo) {
      if (_padPointers.isEmpty) {
        if (!_padTwoMoved && nowUs - _padStartedUs <= 300000) {
          _padQueue.add(<String, Object>{
            'action': QfrTouchAction.rclick,
            'payload': const <String, Object>{},
          });
          unawaited(_padPump());
        }
        _padClearInteraction();
      }
      return;
    }
    if (_padPointers.isNotEmpty) return;
    _padLongTimer?.cancel();
    _padLongTimer = null;
    if (_padDragPressed) {
      _padPendingX = 0;
      _padPendingY = 0;
      _padQueue.add(<String, Object>{
        'action': QfrTouchAction.up,
        'payload': const <String, Object>{},
      });
      _padDragPressed = false;
      _padDragArmed = false;
      _padClearInteraction();
      if (mounted) setState(() {});
      unawaited(_padPump());
      return;
    }
    if (_padMoved || _padLong) {
      _padClearInteraction();
      return;
    }
    if (nowUs - _padLastTapUs <= 320000 &&
        (p - _padLastTapPos).distance <= 24) {
      _padTapTimer?.cancel();
      _padTapTimer = null;
      _padLastTapUs = -100000000;
      _padPointers.clear();
      _padMoved = false;
      _padLong = false;
      _padTwo = false;
      _padTwoMoved = false;
      _padQueue.add(<String, Object>{
        'action': QfrTouchAction.dclick,
        'payload': const <String, Object>{},
      });
      unawaited(_padPump());
      return;
    }
    _padLastTapUs = nowUs;
    _padLastTapPos = p;
    _padTapTimer?.cancel();
    _padTapTimer = Timer(const Duration(milliseconds: 320), () {
      _padTapTimer = null;
      _padLastTapUs = -100000000;
      if (mounted) {
        _padQueue.add(<String, Object>{
          'action': QfrTouchAction.click,
          'payload': const <String, Object>{},
        });
        unawaited(_padPump());
      }
    });
    _padPointers.clear();
    _padMoved = false;
    _padLong = false;
    _padTwo = false;
    _padTwoMoved = false;
    _padDragPressed = false;
  }

  void _padCancel(PointerCancelEvent e) {
    if (!_padPointers.containsKey(e.pointer)) return;
    _padForceRelease();
    _padTapTimer?.cancel();
    _padTapTimer = null;
    _padLastTapUs = -100000000;
    _padClearInteraction();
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

  @override
  Widget build(BuildContext context) {
    final canInput = _has(QfrTouchAction.key);
    final canPad = _padAllowed();
    final previewMaxHeight = MediaQuery.sizeOf(context).height * 0.6;
    return Column(
      children: [
        ConstrainedBox(
          constraints: BoxConstraints(maxHeight: previewMaxHeight),
          child: AspectRatio(
            aspectRatio: widget.image.width / widget.image.height,
            child: LayoutBuilder(
              builder: (context, bounds) {
                Map<String, Object> position(Offset offset) => {
                  'x': (offset.dx / bounds.maxWidth).clamp(0.0, 1.0),
                  'y': (offset.dy / bounds.maxHeight).clamp(0.0, 1.0),
                };
                final canScroll = _has(QfrTouchAction.scroll) && !_touchpadMode;
                final padModeNow = _touchpadMode && canPad;
                return Listener(
                  behavior: HitTestBehavior.opaque,
                  onPointerDown: padModeNow ? _padDown : (!canScroll ? null : (e) {
                    if (_scrollPointer != null) {
                      return;
                    }
                    _scrollPointer = e.pointer;
                    _pendingScroll = Offset.zero;
                    _scrollDragging = false;
                    _longPressConsumed = false;
                    _scrollVelocity = Offset.zero;
                    _lastPointerLocal = e.localPosition;
                    _lastMoveUs = e.timeStamp.inMicroseconds;
                    _scrollAt = position(e.localPosition);
                  }),
                  onPointerMove: padModeNow ? _padMove : (!canScroll ? null : (e) {
                    if (e.pointer != _scrollPointer || _longPressConsumed) {
                      return;
                    }
                    final delta = e.localPosition - _lastPointerLocal;
                    _lastPointerLocal = e.localPosition;
                    final nowUs = e.timeStamp.inMicroseconds;
                    final dtMs = (nowUs - _lastMoveUs) / 1000;
                    _lastMoveUs = nowUs;
                    if (dtMs > 0) _scrollVelocity = delta / dtMs;
                    _pendingScroll += delta;
                    if (!_scrollDragging && _pendingScroll.distance < 3) {
                      return;
                    }
                    _scrollDragging = true;
                    _scrollAt = position(e.localPosition);
                    unawaited(_pumpScroll());
                  }),
                  onPointerUp: padModeNow ? _padUp : (!canScroll ? null : (e) {
                    if (e.pointer != _scrollPointer) return;
                    _scrollPointer = null;
                    if (_scrollDragging) {
                      _scrollDragging = false;
                      _startScrollInertia();
                    }
                  }),
                  onPointerCancel: padModeNow ? _padCancel : (!canScroll ? null : (e) {
                    if (e.pointer != _scrollPointer) return;
                    _scrollPointer = null;
                    _scrollDragging = false;
                    _pendingScroll = Offset.zero;
                    _inertiaTimer?.cancel();
                    _inertiaTimer = null;
                  }),
                  child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTapUp: (!_has(QfrTouchAction.tap) || _touchpadMode)
                      ? null
                      : (d) {
                          if (_scrollDragging) return;
                          unawaited(
                            _action(
                              QfrTouchAction.tap,
                              position(d.localPosition),
                            ),
                          );
                        },
                  onDoubleTapDown: (!_has(QfrTouchAction.doubleTap) || _touchpadMode)
                      ? null
                      : (d) => _tap2 = d.localPosition,
                  onDoubleTap: (!_has(QfrTouchAction.doubleTap) || _touchpadMode)
                      ? null
                      : () {
                          if (_scrollDragging) return;
                          final tap = _tap2;
                          _tap2 = null;
                          if (tap != null) {
                            unawaited(
                              _action(QfrTouchAction.doubleTap, position(tap)),
                            );
                          }
                        },
                  onDoubleTapCancel: (!_has(QfrTouchAction.doubleTap) || _touchpadMode)
                      ? null
                      : () => _tap2 = null,
                  onLongPressStart: (!_has(QfrTouchAction.right) || _touchpadMode)
                      ? null
                      : (d) {
                          _longPressConsumed = true;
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
                  ),
                );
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
            if (canPad)
              TextButton(
                onPressed: () => _setTouchpadMode(!_touchpadMode),
                child: Text(_touchpadMode ? '触控板：开' : '触控板：关'),
              ),
            if (canPad && _touchpadMode) ...[
              Text('灵敏度 ${_padSensitivity.toStringAsFixed(2)}'),
              SizedBox(
                width: 140,
                child: Slider(
                  value: _padSensitivity,
                  min: 0.25,
                  max: 3,
                  divisions: 11,
                  onChanged: _setPadSensitivity,
                ),
              ),
              TextButton(
                onPressed: () => setState(() => _padDragArmed = !_padDragArmed),
                child: Text(_padDragArmed ? '拖拽：开' : '拖拽：关'),
              ),
            ],
            if (canPad)
              Text(_touchpadMode ? '触控板模式：单指移指针，双指滚动' : '直接触控模式'),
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
