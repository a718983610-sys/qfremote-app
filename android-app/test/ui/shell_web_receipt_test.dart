import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/core/constants.dart';
import 'package:qfremote/ui/theme.dart';
import 'package:qfremote/ui/web_page.dart';

// 只替换平台视图。回调用生产入口 ShellWebPage 构造的实际插件参数，
// 不访问真实服务、系统浏览器或剪贴板。
class _Platform extends InAppWebViewPlatform {
  @override
  PlatformInAppWebViewWidget createPlatformInAppWebViewWidget(
    PlatformInAppWebViewWidgetCreationParams params,
  ) => _Surface(params);
}

class _Surface extends PlatformInAppWebViewWidget {
  _Surface(super.params) : super.implementation();

  @override
  Widget build(BuildContext context) => const SizedBox.expand();

  @override
  T controllerFromPlatform<T>(PlatformInAppWebViewController controller) =>
      throw UnsupportedError('No native controller');

  @override
  void dispose() {}
}

class _Controller extends Fake implements InAppWebViewController {}

const _entry = '$kServerOrigin/appeal?dc=example-123&ch=android#private';
const _launch = MethodChannel('plugins.flutter.io/url_launcher');

Future<void> _open(
  WidgetTester t, {
  String url = _entry,
  bool dark = false,
  double scale = 1,
}) async {
  await t.pumpWidget(
    MaterialApp(
      theme: dark ? QfTheme.dark() : QfTheme.light(),
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: TextScaler.linear(scale)),
        child: child!,
      ),
      home: ShellWebPage(
        palette: QfPalette(dark ? QfThemeMode.dark : QfThemeMode.light),
        title: '申诉换绑设备',
        url: url,
      ),
    ),
  );
}

PlatformInAppWebViewWidgetCreationParams _params(WidgetTester t) =>
    t.widget<InAppWebView>(find.byType(InAppWebView)).platform.params;

WebResourceRequest _request({bool? main = true}) => WebResourceRequest(
  url: WebUri(_entry),
  isForMainFrame: main,
  method: 'POST',
);

void _http(
  PlatformInAppWebViewWidgetCreationParams p,
  int? code, {
  bool? main = true,
}) {
  p.onReceivedHttpError!(
    _Controller(),
    _request(main: main),
    WebResourceResponse(statusCode: code, reasonPhrase: 'private'),
  );
}

void _network(
  PlatformInAppWebViewWidgetCreationParams p,
  WebResourceErrorType type, {
  bool? main = true,
}) {
  p.onReceivedError?.call(
    _Controller(),
    _request(main: main),
    WebResourceError(type: type, description: 'private raw detail'),
  );
}

Future<NavigationActionPolicy?> _navigate(
  PlatformInAppWebViewWidgetCreationParams p,
  String url,
) async => p.shouldOverrideUrlLoading!(
  _Controller(),
  NavigationAction(request: URLRequest(url: WebUri(url)), isForMainFrame: true),
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() => InAppWebViewPlatform.instance = _Platform());

  testWidgets('仅主框错误替换网页；分资源、取消及业务限制页保留', (t) async {
    await _open(t);
    final p = _params(t);
    _http(p, 500, main: false);
    _http(p, 404, main: null);
    _http(p, 403);
    _http(p, null);
    _network(p, WebResourceErrorType.TIMEOUT, main: false);
    _network(p, WebResourceErrorType.CANCELLED);
    await t.pump();
    expect(find.byType(InAppWebView), findsOneWidget);
    expect(find.text('重试'), findsNothing);
    _network(p, WebResourceErrorType.TIMEOUT);
    await t.pump();
    expect(find.textContaining('加载超时'), findsOneWidget);
    expect(find.byType(InAppWebView), findsNothing);
    expect(find.textContaining('private'), findsNothing);
    await t.pump(const Duration(seconds: 20));
    expect(find.byType(InAppWebView), findsNothing);
    await t.tap(find.text('重试'));
    await t.pump();
    _network(_params(t), WebResourceErrorType.HOST_LOOKUP);
    await t.pump();
    expect(find.textContaining('检查网络'), findsOneWidget);
  });

  testWidgets('404 替换错误正文；手动重开入口，不重放 POST，旧渲染器不能清掉或覆盖失败', (t) async {
    await _open(t);
    final p = _params(t);
    _http(p, 404);
    p.onLoadStart?.call(_Controller(), WebUri(_entry));
    p.onRenderProcessGone!(
      _Controller(),
      RenderProcessGoneDetail(didCrash: true),
    );
    await t.pump();
    expect(find.textContaining('HTTP 404'), findsOneWidget);
    expect(find.byType(InAppWebView), findsNothing);
    await t.tap(find.text('重试'));
    await t.pump();
    final next = _params(t);
    expect(next.initialUrlRequest!.url.toString(), _entry);
    expect(next.initialUrlRequest!.method, anyOf(isNull, 'GET'));
    expect(next.initialUrlRequest!.body, isNull);
    _http(p, 500);
    p.onRenderProcessGone!(
      _Controller(),
      RenderProcessGoneDetail(didCrash: false),
    );
    await t.pump();
    expect(find.text('重试'), findsNothing);
    next.onRenderProcessGone!(
      _Controller(),
      RenderProcessGoneDetail(didCrash: true),
    );
    await t.pump();
    expect(find.textContaining('进程已退出'), findsOneWidget);
    expect(find.byType(InAppWebView), findsNothing);
  });

  testWidgets('复制只给固定错误和状态，不暴露查询参数或平台描述，复制失败不报成功', (t) async {
    var fail = false;
    final writes = <String>[];
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add(call.arguments['text'] as String);
          if (fail) throw PlatformException(code: 'private');
        }
        return null;
      },
    );
    await _open(t);
    _http(_params(t), 503);
    await t.pump();
    expect(writes, isEmpty);
    await t.tap(find.text('复制日志'));
    await t.pump();
    expect(writes, ['页面加载失败（HTTP 503），请重试。']);
    expect(find.text('错误信息已复制。'), findsOneWidget);
    fail = true;
    await t.tap(find.text('复制日志'));
    await t.pump();
    expect(find.text('错误信息已复制。'), findsNothing);
    expect(find.text('复制失败，请重试。'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('复制中防重，切换入口后旧复制和加载回执不串页', (t) async {
    final result = Completer<void>();
    var calls = 0;
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          calls++;
          await result.future;
        }
        return null;
      },
    );
    await _open(t);
    final old = _params(t);
    _http(old, 503);
    await t.pump();
    await t.tap(find.text('复制日志'));
    await t.pump();
    await t.tap(find.text('复制日志'));
    await t.pump();
    expect(calls, 1);
    const next = '$kServerOrigin/license/status';
    await _open(t, url: next);
    result.complete();
    _http(old, 404);
    await t.pumpAndSettle();
    expect(_params(t).initialUrlRequest!.url.toString(), next);
    expect(find.text('错误信息已复制。'), findsNothing);
    expect(find.text('重试'), findsNothing);
  });

  testWidgets('外链 false 有反馈；原站照常，非网页及旧实例不外跳', (t) async {
    var calls = 0;
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(_launch, (
      call,
    ) async {
      calls++;
      return false;
    });
    await _open(t);
    final p = _params(t);
    expect(await _navigate(p, _entry), NavigationActionPolicy.ALLOW);
    expect(
      await _navigate(p, 'mailto:test@example.invalid'),
      NavigationActionPolicy.CANCEL,
    );
    expect(calls, 0);
    const ext = 'https://example.invalid/help';
    expect(await _navigate(p, ext), NavigationActionPolicy.CANCEL);
    await t.pumpAndSettle();
    expect(calls, 1);
    expect(find.textContaining('无法打开此外链'), findsOneWidget);
    _http(p, 503);
    expect(await _navigate(p, ext), NavigationActionPolicy.CANCEL);
    expect(calls, 1);
  });

  testWidgets('旧入口的外链回执晚到，不在新入口显示失败', (t) async {
    final launch = Completer<bool>();
    var calls = 0;
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(_launch, (
      _,
    ) async {
      calls++;
      return launch.future;
    });
    await _open(t);
    final p = _params(t);
    await _navigate(p, 'https://example.invalid/help');
    expect(calls, 1);
    await _open(t, url: '$kServerOrigin/purchase');
    launch.completeError(PlatformException(code: 'mock'));
    await t.pumpAndSettle();
    expect(find.textContaining('无法打开此外链'), findsNothing);
    expect(t.takeException(), isNull);
  });

  for (final dark in [false, true]) {
    testWidgets('窄屏大字 240×300 失败页操作可滚动可达，暗色=$dark', (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(240, 300);
      addTearDown(t.view.reset);
      t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (_) async => null,
      );
      await _open(t, dark: dark, scale: 2);
      _http(_params(t), 503);
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      for (final label in ['复制日志', '重试']) {
        final button = find.ancestor(
          of: find.text(label),
          matching: find.byType(QfButtonTapTarget),
        );
        await t.ensureVisible(button);
        await t.pumpAndSettle();
        expect(button.hitTestable(), findsOneWidget);
        expect(t.getSize(button).height, greaterThanOrEqualTo(44));
        if (label == '复制日志') {
          await t.tap(button);
          await t.pumpAndSettle();
          final receipt = t.getRect(find.text('错误信息已复制。'));
          expect(receipt.bottom, lessThanOrEqualTo(300));
        }
      }
      await t.tap(find.text('重试'));
      await t.pumpAndSettle();
      expect(find.byType(InAppWebView), findsOneWidget);
      expect(t.takeException(), isNull);
    });
  }
}
