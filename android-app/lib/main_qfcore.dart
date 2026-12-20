import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'app/session/native_account.dart';
import 'ui/product_native_page.dart';
import 'ui/theme.dart';

void main() => runApp(const NativeEntry());

class NativeEntry extends StatefulWidget {
  const NativeEntry({super.key});

  @override
  State<NativeEntry> createState() => _NativeEntryState();
}

class _NativeEntryState extends State<NativeEntry> with WidgetsBindingObserver {
  final name = TextEditingController();
  final password = TextEditingController();
  bool register = false, waiting = false, obscured = true;
  String? error;
  NativeAccount? session;
  int generation = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    name.dispose();
    password.dispose();
    session?.clear();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.detached) {
      generation++;
      password.clear();
      session?.clear();
      if (waiting) setState(() => waiting = false);
    }
  }

  Future<void> submit() async {
    if (waiting) return;
    if (name.text.trim().isEmpty || password.text.isEmpty) {
      setState(() => error = '请输入账号和登录密码。');
      return;
    }
    setState(() {
      waiting = true;
      error = null;
    });
    final epoch = ++generation;
    try {
      final next = await NativeAccount.pair();
      if (!mounted || epoch != generation) return;
      next.prepare(name.text.trim(), password.text, register);
      password.clear();
      setState(() {
        session = next;
        register = false;
      });
    } catch (_) {
      if (mounted && epoch == generation) {
        setState(() => error = '未能核对配对信息。请检查网络，稍后重试。');
      }
    } finally {
      if (mounted && epoch == generation) setState(() => waiting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final current = session;
    if (current != null) {
      return QfrNativeProductPage(
        binding: current.binding,
        onReturn: () {
          current.clear();
          if (mounted && current == session) setState(() => session = null);
        },
      );
    }
    return MaterialApp(
      theme: QfTheme.light(),
      darkTheme: QfTheme.dark(),
      debugShowCheckedModeBanner: false,
      home: Scaffold(
        body: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 396),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Row(
                      children: [
                        Image.asset('assets/icon.png', width: 44, height: 44),
                        const SizedBox(width: 12),
                        const Flexible(
                          child: Text(
                            'QFRemote',
                            style: TextStyle(
                              fontWeight: FontWeight.w600,
                              fontSize: 22,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 36),
                    Text(
                      register ? '创建账号' : '登录查看设备',
                      style: const TextStyle(
                        fontWeight: FontWeight.w600,
                        fontSize: 26,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      register
                          ? '账号为 3–64 个英文字母、数字或 . _ -，密码至少 8 位。'
                          : '使用电脑上的同一账号，查看已授权的设备。',
                      style: const TextStyle(fontSize: 14, height: 22 / 14),
                    ),
                    const SizedBox(height: 24),
                    TextField(
                      controller: name,
                      enabled: !waiting,
                      autocorrect: false,
                      textInputAction: TextInputAction.next,
                      decoration: const InputDecoration(
                        labelText: '账号',
                        prefixIcon: Icon(Icons.person_outline),
                      ),
                    ),
                    const SizedBox(height: 16),
                    TextField(
                      controller: password,
                      enabled: !waiting,
                      obscureText: obscured,
                      enableSuggestions: false,
                      autocorrect: false,
                      onSubmitted: (_) => submit(),
                      decoration: InputDecoration(
                        labelText: '登录密码',
                        prefixIcon: const Icon(Icons.lock_outline),
                        suffixIcon: IconButton(
                          tooltip: obscured ? '显示密码' : '隐藏密码',
                          onPressed: () => setState(() => obscured = !obscured),
                          icon: Icon(
                            obscured
                                ? Icons.visibility_outlined
                                : Icons.visibility_off_outlined,
                          ),
                        ),
                      ),
                    ),
                    if (error case final message?)
                      Padding(
                        padding: const EdgeInsets.only(top: 12),
                        child: Semantics(
                          liveRegion: true,
                          child: Text(message),
                        ),
                      ),
                    const SizedBox(height: 20),
                    FilledButton(
                      style: FilledButton.styleFrom(
                        minimumSize: const Size(44, 48),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(10),
                        ),
                      ),
                      onPressed: waiting ? null : submit,
                      child: Text(
                        waiting
                            ? '正在核对服务…'
                            : register
                            ? '注册并登录'
                            : '登录',
                      ),
                    ),
                    TextButton(
                      onPressed: waiting
                          ? null
                          : () => setState(() {
                              register = !register;
                              error = null;
                            }),
                      child: Text(register ? '已有账号，返回登录' : '创建账号'),
                    ),
                    TextButton(
                      onPressed: () async {
                        try {
                          await const MethodChannel('qfremote/bridge')
                              .invokeMethod('support.openFeedback');
                        } catch (_) {
                          if (mounted) setState(() => error = '请在官网打开顾客反馈。');
                        }
                      },
                      child: const Text('顾客反馈'),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
