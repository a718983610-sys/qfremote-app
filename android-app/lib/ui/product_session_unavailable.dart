import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'theme.dart';

/// Native, local-only state. Never mount the legacy shell underneath this
/// page: a same-document navigation may start its iframe before Dart hears it.
class ProductSessionUnavailable extends StatelessWidget {
  const ProductSessionUnavailable({super.key, required this.product});

  final bool product;

  @override
  Widget build(BuildContext context) {
    // Deliberately no home/routes/Navigator. Initial routes and later
    // navigation messages must not open a previous device or a login shell.
    return MaterialApp(
      title: 'QFRemote',
      debugShowCheckedModeBanner: false,
      theme: QfTheme.light(),
      darkTheme: QfTheme.dark(),
      builder: (context, _) => _body(context),
    );
  }

  Widget _body(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 400),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Semantics(
                    header: true,
                    child: Text(
                      product ? '远程连接尚未开放' : '连接配置不可用',
                      style: theme.textTheme.headlineSmall,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    product
                        ? '此构建尚未接入 QFCore 会话服务，未连接任何设备；AI 桥接尚未开放。'
                        : '此构建缺少有效的会话配置，未连接任何设备。',
                    style: theme.textTheme.bodyLarge,
                  ),
                  TextButton(
                    onPressed: () async {
                      var opened = false;
                      try {
                        opened = await const MethodChannel('qfremote/bridge')
                                .invokeMethod<bool>('support.openFeedback') ??
                            false;
                      } on PlatformException {
                        opened = false;
                      } on MissingPluginException {
                        opened = false;
                      }
                      if (!opened && context.mounted) {
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(content: Text('无法打开浏览器，请稍后重试。')),
                        );
                      }
                    },
                    child: const Text('提交反馈'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
