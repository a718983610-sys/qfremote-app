import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:url_launcher/url_launcher.dart';

import '../app/design_tokens.dart' show QfSpacing;
import '../core/svc_urls.dart';
import '../core/webview_cookie_policy.dart';
import 'core/widgets.dart' show QfButton, QfOutlinedButton;
import 'frame.dart';
import 'theme.dart';

/// 壳内网页页（2.3.1）：购买页 /purchase、状态查询页 /license/status、
/// 申诉页 /appeal、智能客服等自有页面一律在本页同框打开（顶部原生页栏＋
/// 返回），不整页外跳、不跳系统浏览器（站长「下载与入口不许跳出」口径）。
///
/// 底部安全区口径（排版批1 P36 裁定，2026-10-31）：本页有意全幅不加原生
/// 底部 inset——壳内网页（网页 SPA）自身已按 env(safe-area-inset-bottom)
/// 给底导航/弹窗/贴底按钮留白，原生侧再叠一层会双计留白并压缩网页高度。
/// 若将来装入不自带安全区的第三方页，先在网页侧补 env() 再评估本页。
///
/// 2.4.5 B2/B3/B19：主框 HTTP ≥500/404 时显示原生重试页，
/// 不直接展示服务端错误页；证书校验走系统默认（失败一律 CANCEL，不
/// PROCEED）；外站链接改走系统浏览器打开，不在壳内打开（防钓鱼）。
class ShellWebPage extends StatefulWidget {
  final QfPalette palette;
  final String title;
  final String url;

  const ShellWebPage({
    super.key,
    required this.palette,
    required this.title,
    required this.url,
  });

  @override
  State<ShellWebPage> createState() => _ShellWebPageState();
}

class _ShellWebPageState extends State<ShellWebPage> {
  int _rendererGeneration = 0;
  String? _failure;
  String? _copyResult;
  bool _copying = false;
  final _feedbackKey = GlobalKey();

  @override
  void didUpdateWidget(ShellWebPage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.url != widget.url) _newAttempt();
  }

  // 手动重开入口，不 reload 已退出的进程，也不重放网页内的表单提交。
  void _newAttempt() {
    _rendererGeneration++;
    _failure = null;
    _copyResult = null;
    _copying = false;
  }

  bool _current(int generation) =>
      mounted && generation == _rendererGeneration && _failure == null;

  void _fail(int generation, String message) {
    if (_current(generation)) setState(() => _failure = message);
  }

  Future<void> _openExternal(Uri url, int generation) async {
    try {
      if (await launchUrl(url, mode: LaunchMode.externalApplication)) return;
    } catch (_) {
      // 平台也可能直接返回 false，两种失败都要反馈。
    }
    if (!mounted ||
        !_current(generation) ||
        ModalRoute.of(context)?.isCurrent != true) {
      return;
    }
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(const SnackBar(content: Text('无法打开此外链，请稍后重试。')));
  }

  Future<void> _copyLog(int generation) async {
    final message = _failure;
    if (_copying || message == null || generation != _rendererGeneration) {
      return;
    }
    setState(() {
      _copying = true;
      _copyResult = null;
    });
    var copied = false;
    try {
      // 入口地址可能带换绑设备码。只复制固定文案和真实 HTTP 状态，
      // 不复制 URL、网页正文、插件描述或平台异常。
      await Clipboard.setData(ClipboardData(text: message));
      copied = true;
    } catch (_) {
      // 下方保留重试入口，不把调用发出当成复制成功。
    }
    if (!mounted || generation != _rendererGeneration) return;
    setState(() {
      _copying = false;
      _copyResult = copied ? '错误信息已复制。' : '复制失败，请重试。';
    });
    // 大字短窗下操作行可能正好贴底，确保回执也能看见。
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || generation != _rendererGeneration) return;
      final target = _feedbackKey.currentContext;
      if (target != null) {
        unawaited(
          Scrollable.ensureVisible(
            target,
            alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
          ),
        );
      }
    });
  }

  Widget _failurePane(QfPalette p, String message, int generation) {
    // 仅原生失败页补底部安全区；正常网页仍全幅。短窗可以滚到全部操作。
    return ColoredBox(
      color: p.surface1,
      child: SafeArea(
        top: false,
        child: Center(
          child: SingleChildScrollView(
            primary: false,
            padding: const EdgeInsets.all(QfSpacing.xl),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.error_outline, color: p.danger, size: 32),
                  const SizedBox(height: QfSpacing.md),
                  Semantics(
                    liveRegion: true,
                    child: Text(
                      message,
                      textAlign: TextAlign.center,
                      style: QfType.title16(p.onCard),
                    ),
                  ),
                  const SizedBox(height: QfSpacing.sm),
                  Text(
                    '重试会重新打开入口。如已提交，请先核对结果，避免重复提交。',
                    textAlign: TextAlign.center,
                    style: QfType.body14(p.onCard),
                  ),
                  const SizedBox(height: QfSpacing.lg),
                  Wrap(
                    alignment: WrapAlignment.center,
                    spacing: QfSpacing.md,
                    runSpacing: QfSpacing.sm,
                    children: [
                      QfButton(
                        label: '重试',
                        palette: p,
                        onPressed: () {
                          if (generation == _rendererGeneration &&
                              _failure != null) {
                            setState(_newAttempt);
                          }
                        },
                      ),
                      QfOutlinedButton(
                        label: '复制日志',
                        palette: p,
                        onPressed: _copying ? null : () => _copyLog(generation),
                      ),
                    ],
                  ),
                  if (_copyResult != null) ...[
                    const SizedBox(height: QfSpacing.sm),
                    Semantics(
                      key: _feedbackKey,
                      liveRegion: true,
                      child: Text(
                        _copyResult!,
                        textAlign: TextAlign.center,
                        style: QfType.body14(p.onCard),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.palette;
    final generation = _rendererGeneration;
    final failure = _failure;
    return Scaffold(
      backgroundColor: p.pageColor,
      body: Column(
        children: [
          QfPageHeader(
            palette: p,
            title: widget.title,
            onBack: () => Navigator.of(context).pop(),
          ),
          if (failure != null)
            Expanded(child: _failurePane(p, failure, generation))
          else
            Expanded(
              child: InAppWebView(
                key: ValueKey('shell-$_rendererGeneration'),
                initialUrlRequest: URLRequest(url: WebUri(widget.url)),
                initialSettings: InAppWebViewSettings(
                  javaScriptEnabled: true,
                  domStorageEnabled: true,
                  databaseEnabled: true,
                  cacheEnabled: true,
                  // S-044：壳内页同源，第三方 Cookie 关（分槽配置见
                  // WebViewCookiePolicy；两态验证见 verificationMatrix）。
                  thirdPartyCookiesEnabled:
                      WebViewCookiePolicy.thirdPartyCookiesEnabledForShellPage,
                  // S-027：订阅渲染进程死亡事件（壳内页同款恢复）。
                  useOnRenderProcessGone: true,
                  useShouldOverrideUrlLoading: true,
                  mediaPlaybackRequiresUserGesture: false,
                  allowsInlineMediaPlayback: true,
                  applicationNameForUserAgent: 'QFRemote',
                ),
                // S-027：主框失败即移除旧实例；只允许手动换代重建。
                onRenderProcessGone: (controller, detail) {
                  _fail(generation, '页面进程已退出，请重试。');
                },
                onRenderProcessResponsive: (controller, url) async {
                  debugPrint('QFRenderer shell responsive');
                  return null;
                },
                shouldOverrideUrlLoading: (controller, action) async {
                  if (!_current(generation)) {
                    return NavigationActionPolicy.CANCEL;
                  }
                  final u = action.request.url;
                  if (u == null) return NavigationActionPolicy.CANCEL;
                  if (u.scheme != 'http' && u.scheme != 'https') {
                    return NavigationActionPolicy.CANCEL;
                  }
                  // 外站链接走系统浏览器，不在壳内打开（B19）。
                  if (!SvcUrls.instance.isAllowedWebViewNavigation(
                    u.toString(),
                  )) {
                    unawaited(
                      _openExternal(Uri.parse(u.toString()), generation),
                    );
                    return NavigationActionPolicy.CANCEL;
                  }
                  return NavigationActionPolicy.ALLOW;
                },
                onReceivedError: (controller, request, error) {
                  if (request.isForMainFrame != true ||
                      error.type == WebResourceErrorType.CANCELLED) {
                    return;
                  }
                  final type = error.type;
                  if (type == WebResourceErrorType.TIMEOUT) {
                    _fail(generation, '页面加载超时，请重试。');
                  } else if (type == WebResourceErrorType.HOST_LOOKUP ||
                      type == WebResourceErrorType.CANNOT_CONNECT_TO_HOST) {
                    _fail(generation, '无法连接到网站，请检查网络后重试。');
                  } else {
                    _fail(generation, '页面加载失败，请稍后重试。');
                  }
                },
                onReceivedHttpError: (controller, request, response) {
                  // B2：仅替换主框 404/服务异常，保留正常业务限制页。
                  final status = response.statusCode;
                  if (request.isForMainFrame != true || status == null) return;
                  if (status == 404) {
                    _fail(generation, '页面不存在（HTTP 404），请重试。');
                  } else if (status >= 500) {
                    _fail(generation, '页面加载失败（HTTP $status），请重试。');
                  }
                },
                onReceivedServerTrustAuthRequest:
                    (controller, challenge) async {
                      // 2.4.5 B3：公共 CA 走系统默认校验；本回调只在系统校验
                      // 失败时才被调用，失败一律 CANCEL，不 PROCEED。
                      return ServerTrustAuthResponse(
                        action: ServerTrustAuthResponseAction.CANCEL,
                      );
                    },
              ),
            ),
        ],
      ),
    );
  }
}
