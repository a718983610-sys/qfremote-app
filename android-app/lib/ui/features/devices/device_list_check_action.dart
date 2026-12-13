import 'package:flutter/material.dart';

import '../../core/text_action.dart';

/// 列表尚未就绪时的原生操作。只转交点击，是否可以重新核实仍由宿主决定。
class DeviceListCheckAction extends StatelessWidget {
  const DeviceListCheckAction({super.key, required this.onPressed});

  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => Center(
    child: SingleChildScrollView(
      primary: false,
      child: QfTextAction(
        onPressed: onPressed,
        child: const Text('核实当前账号的设备列表', textAlign: TextAlign.center),
      ),
    ),
  );
}
