import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:qfremote/main.dart';
import 'package:qfremote/ui/frame.dart';
import 'package:qfremote/ui/overlays.dart';

/// 本地夹具：任何 HttpClient 都立刻失败，不访问正式域名。
class _BlockedHttp extends Fake implements HttpClient {
  @override
  set connectionTimeout(Duration? value) {}

  @override
  Future<HttpClientRequest> getUrl(Uri url) {
    throw const SocketException('local fixture blocks network');
  }

  @override
  Future<HttpClientRequest> postUrl(Uri url) {
    throw const SocketException('local fixture blocks network');
  }

  @override
  void close({bool force = false}) {}
}

class _BlockedOverrides extends HttpOverrides {
  @override
  HttpClient createHttpClient(SecurityContext? context) => _BlockedHttp();
}

class _FakeInAppWebViewWidget extends PlatformInAppWebViewWidget {
  _FakeInAppWebViewWidget(super.params) : super.implementation();

  @override
  Widget build(BuildContext context) => const SizedBox.expand();

  @override
  T controllerFromPlatform<T>(PlatformInAppWebViewController controller) =>
      throw UnimplementedError('测试假平台不产生控制器');

  @override
  void dispose() {}
}

class _FakeInAppWebViewPlatform extends InAppWebViewPlatform {
  @override
  PlatformInAppWebViewWidget createPlatformInAppWebViewWidget(
    PlatformInAppWebViewWidgetCreationParams params,
  ) => _FakeInAppWebViewWidget(params);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('设置读不到时不能停在没有出口的启动画面', (t) async {
    final previous = HttpOverrides.current;
    HttpOverrides.global = _BlockedOverrides();
    addTearDown(() => HttpOverrides.global = previous);
    InAppWebViewPlatform.instance = _FakeInAppWebViewPlatform();
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      const MethodChannel('dev.fluttercommunity.plus/package_info'),
      (call) async => <String, dynamic>{
        'appName': 'QFRemote',
        'packageName': 'com.qingfeng.qfremote',
        'version': '3.0.0',
        'buildNumber': '30000',
        'buildSignature': '',
        'installerStore': '',
      },
    );
    messenger.setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/path_provider'),
      (call) async => '/tmp',
    );
    messenger.setMockMethodCallHandler(
      const MethodChannel('plugins.it_nomads.com/flutter_secure_storage'),
      (call) async => null,
    );
    t.view.physicalSize = const Size(360, 800);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);

    await t.pumpWidget(const QfRemoteApp());
    await t.pump();
    // 设置通道没有夹具时，读取会拖到 10 秒超时；启动盖再给 30 秒上限。
    // 过了这两段，主框架必须在，启动画面必须撤下。
    await t.pump(const Duration(seconds: 45));

    expect(find.byType(IndexedStack), findsOneWidget);
    expect(find.byType(QfTabBar), findsNothing);
    expect(find.byType(SplashView), findsNothing);

    await t.pumpWidget(const SizedBox.shrink());
    await t.pump(const Duration(seconds: 1));
  });
}
